// Aba Locação: contratos de veículos e embarcações vêm do Custos Fixos.
//
// DESLIGADA a pedido do dono (dez/2026). Para voltar, troque
// LOCACAO_DO_FINANCEIRO para true: a aba, os valores na aba Veículos e o custo
// de locação nos Indicadores reaparecem. Os veículos locados continuam no
// cadastro (Abast), com OS, plano e abastecimento, esteja ligada ou não.
//
// O Custos Fixos é outro sistema (outro Supabase). A frota lê só a função
// frota.locacoes() de lá, com o usuário "frota_leitura", que não acessa mais
// nada (database/006_custosfixos_frota_leitura.sql). A conexão vem da
// variável CUSTOSFIXOS_DB_URL; sem ela a aba continua usando a planilha.
//
// Os dados do veículo (marca, modelo, ano, setor, KM) vêm do cadastro do
// Abast (tabela vehicles), ligados pela placa. A conferência mostra o que
// está diferente entre os dois sistemas.

import pg from 'pg';
import { sbTodos, hojeSantarem } from './frotaComum.js';

export const LOCACAO_DO_FINANCEIRO = false;

const DB_URL = process.env.CUSTOSFIXOS_DB_URL || '';
const CACHE_MS = 10 * 60 * 1000;
const DIAS_AVISO_FIM = 60;

let pool = null;
let cache = null;
let cacheAt = 0;

export const custosFixosConfigurado = () => !!DB_URL;

// Datas (tipo date) chegam como texto "AAAA-MM-DD", sem conversão de fuso.
pg.types.setTypeParser(1082, (v) => v);

function conexao() {
  if (!pool) {
    // O pooler do Supabase exige SSL; o certificado é da própria Supabase.
    const url = DB_URL.replace(/[?&]sslmode=[^&]*/g, '');
    pool = new pg.Pool({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
      max: 2,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    });
    pool.on('error', (err) => console.error('[locacao] conexão Custos Fixos:', err?.message || err));
  }
  return pool;
}

const limparPlaca = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const txt = (v) => String(v ?? '').trim();

/** Tipo do veículo a partir da descrição do contrato ("CAMINHÃO VW…", "PICK UP LEVE…", "4X4 …"). */
export function tipoDaDescricao(desc) {
  const d = txt(desc).toUpperCase();
  if (d.startsWith('CAMINH')) return 'CAMINHÃO';
  if (d.startsWith('PICK')) return 'PICK UP';
  if (d.startsWith('4X4')) return '4X4';
  if (d.startsWith('MOTO')) return 'MOTO';
  return d.split(' ')[0] || 'Outros';
}

function diasEntre(deIso, ateIso) {
  return Math.round((Date.parse(`${ateIso}T12:00:00Z`) - Date.parse(`${deIso}T12:00:00Z`)) / 86400000);
}

/** Situação do contrato pela data de fim. */
export function situacaoContrato(dataFim, hoje) {
  if (!dataFim) return { situacao: 'sem_fim', diasParaFim: null };
  const dias = diasEntre(hoje, dataFim);
  if (dias < 0) return { situacao: 'vencido', diasParaFim: dias };
  if (dias <= DIAS_AVISO_FIM) return { situacao: 'vence_logo', diasParaFim: dias };
  return { situacao: 'em_dia', diasParaFim: dias };
}

function agruparValor(lista, campo) {
  const acc = {};
  for (const v of lista) {
    const k = v[campo] || 'Outros';
    if (!acc[k]) acc[k] = { qtd: 0, valor: 0 };
    acc[k].qtd += 1;
    acc[k].valor += v.valorMensal || 0;
  }
  return Object.entries(acc)
    .sort((a, b) => b[1].valor - a[1].valor)
    .map(([chave, o]) => ({ chave, qtd: o.qtd, valor: o.valor }));
}

const dataIso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);

/**
 * Junta os contratos do Custos Fixos com o cadastro do Abast.
 * contratos: linhas de frota.locacoes(); cadastro: linhas de vehicles.
 */
export function montarLocacao(contratos, cadastro, hoje = hojeSantarem()) {
  const porPlaca = new Map(cadastro.map((v) => [limparPlaca(v.plate), v]));
  const veiculos = [];
  const embarcacoes = [];

  for (const c of contratos) {
    const base = {
      tag: txt(c.tag),
      descricao: txt(c.descricao),
      locadora: txt(c.fornecedor),
      localidade: txt(c.localidade),
      regional: txt(c.regional),
      status: txt(c.status),
      valorMensal: Number(c.valor) || 0,
      dataInicio: dataIso(c.data_inicio),
      dataFim: dataIso(c.data_fim),
      diaVencimento: c.dia_vencimento ?? null,
      centroCusto: txt(c.centro_custo),
      obra: txt(c.obra),
      equipe: txt(c.equipe),
      ...situacaoContrato(dataIso(c.data_fim), hoje),
    };
    if (c.tipo === 'Embarcação') {
      embarcacoes.push(base);
      continue;
    }
    const placa = limparPlaca(c.tag);
    const v = porPlaca.get(placa);
    veiculos.push({
      ...base,
      placa,
      tipo: txt(v?.type) || tipoDaDescricao(c.descricao),
      marca: txt(v?.brand),
      modelo: txt(v?.model) || base.descricao,
      ano: txt(v?.year),
      combustivel: txt(v?.fuel_type),
      setor: txt(v?.sector),
      km: v?.km ?? null,
      noAbast: !!v,
      locadoNoAbast: v ? txt(v.ownership).toUpperCase() === 'LOCADO' : false,
    });
  }

  // Conferência entre os dois sistemas (só veículos com placa; barcos têm
  // códigos diferentes em cada sistema).
  const placasContrato = new Set(veiculos.map((v) => v.placa));
  const semCadastroAbast = veiculos.filter((v) => !v.noAbast).map((v) => ({ placa: v.placa, descricao: v.descricao, locadora: v.locadora }));
  const cadastradoComoProprio = veiculos.filter((v) => v.noAbast && !v.locadoNoAbast).map((v) => ({ placa: v.placa, descricao: v.descricao }));
  const locadosSemContrato = cadastro
    .filter((v) => txt(v.ownership).toUpperCase() === 'LOCADO' && txt(v.status) !== 'Inativo')
    .filter((v) => !/EMBARCA/i.test(txt(v.type)))
    .filter((v) => !placasContrato.has(limparPlaca(v.plate)))
    .map((v) => ({ placa: limparPlaca(v.plate), tipo: txt(v.type), locadora: txt(v.lessor), setor: txt(v.sector) }));

  const custoVeiculos = veiculos.reduce((s, v) => s + v.valorMensal, 0);
  const custoEmbarcacoes = embarcacoes.reduce((s, v) => s + v.valorMensal, 0);
  const ordem = { vencido: 0, vence_logo: 1, em_dia: 2, sem_fim: 3 };
  const porFim = (a, b) => (ordem[a.situacao] - ordem[b.situacao]) || ((a.diasParaFim ?? 1e9) - (b.diasParaFim ?? 1e9));

  return {
    fonte: 'custos_fixos',
    atualizadoEm: new Date().toISOString(),
    veiculos: veiculos.sort((a, b) => b.valorMensal - a.valorMensal || a.placa.localeCompare(b.placa)),
    custoTotal: custoVeiculos,
    valorMedio: veiculos.length ? custoVeiculos / veiculos.length : 0,
    qtdLocadoras: new Set(veiculos.map((v) => v.locadora).filter(Boolean)).size,
    porTipo: agruparValor(veiculos, 'tipo'),
    porLocadora: agruparValor(veiculos, 'locadora'),
    embarcacoes: embarcacoes.sort((a, b) => b.valorMensal - a.valorMensal),
    custoEmbarcacoes,
    contratos: {
      vencidos: veiculos.concat(embarcacoes).filter((v) => v.situacao === 'vencido').sort(porFim),
      vencendo: veiculos.concat(embarcacoes).filter((v) => v.situacao === 'vence_logo').sort(porFim),
      diasAviso: DIAS_AVISO_FIM,
    },
    conferencia: { semCadastroAbast, cadastradoComoProprio, locadosSemContrato },
  };
}

/** Lê o Custos Fixos + cadastro do Abast. Devolve null se estiver desligado ou não configurado. */
export async function carregarLocacao({ force = false } = {}) {
  if (!LOCACAO_DO_FINANCEIRO || !DB_URL) return null;
  if (!force && cache && Date.now() - cacheAt < CACHE_MS) return cache;
  const [{ rows }, cadastro] = await Promise.all([
    conexao().query('select * from frota.locacoes()'),
    sbTodos('/rest/v1/vehicles?select=plate,brand,model,type,year,fuel_type,sector,km,ownership,lessor,status&order=plate.asc'),
  ]);
  cache = montarLocacao(rows, cadastro);
  cacheAt = Date.now();
  return cache;
}
