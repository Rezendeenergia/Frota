// Dados da frota: lê a planilha de veículos do SharePoint e agrega os dados
// de abastecimento para alimentar a página /frota.
//
// Variáveis esperadas (mesmas já configuradas no Render para o painel TV):
//   VEICULOS_SHARE_URL  — URL de compartilhamento do SharePoint da planilha
//                         "Veículos_Rezende.xlsx" (sem ela, retorna lista vazia)
//   ABASTECIMENTO_API_URL / ABASTECIMENTO_API_KEY — já usadas pelo painel TV

import { fetchAbastecimento } from './abastecimentoService.js';
import { carregarLocacao, LOCACAO_DO_FINANCEIRO } from './locacaoCustosFixos.js';
import { carregarFrota } from './veiculos.js';

const SHARE_URL = process.env.VEICULOS_SHARE_URL || '';

// Cache em memória: a planilha de veículos muda pouco; recarrega a cada 30 min.
const CACHE_TTL_MS = 30 * 60 * 1000;
let cacheVeiculos = null;
let cacheVeiculosAt = 0;

// --------------------------------------------------------------------------
// Leitura da planilha
// --------------------------------------------------------------------------

function normalizar(v) {
  return String(v ?? '').trim();
}

function parseMoeda(v) {
  if (v == null || v === '' || v === '#N/A') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^\d,.]/g, '').replace(',', '.'));
  return isNaN(n) ? null : n;
}

/**
 * Converte uma linha da aba "Locados" em objeto estruturado.
 * Colunas: PLACA · MARCA · MODELO · TIPO · ANO · MODELO_ANO · RENAVAM · CHASSI · COR · COMBUSTIVEL · TANQUE · MD_KM · PROPRIEDADE · LOCADORA · VALOR_LOCACAO
 */
function parseLocado(row) {
  const [placa, marca, modelo, tipo, ano, , , , , combustivel, , , , locadora, valorRaw] = row;
  const valor = parseMoeda(valorRaw);
  if (!normalizar(placa)) return null;
  return {
    placa: normalizar(placa),
    marca: normalizar(marca),
    modelo: normalizar(modelo),
    tipo: normalizar(tipo),
    ano: normalizar(ano),
    combustivel: normalizar(combustivel),
    locadora: normalizar(locadora),
    valorMensal: valor,
    propriedade: 'LOCADO',
  };
}

/**
 * Converte uma linha da aba "Próprios".
 * Colunas: PLACA · MARCA · MODELO · TIPO · ANO · MODELO_ANO · PROPRIEDADE · VALOR_NF · CHASSI · NOME_CRLV · OBS
 */
function parseProprio(row) {
  const [placa, marca, modelo, tipo, ano, , , valorNfRaw, , , obs] = row;
  if (!normalizar(placa)) return null;
  return {
    placa: normalizar(placa),
    marca: normalizar(marca),
    modelo: normalizar(modelo),
    tipo: normalizar(tipo),
    ano: normalizar(ano),
    valorPatrimonio: parseMoeda(valorNfRaw),
    obs: normalizar(obs),
    propriedade: 'PRÓPRIO',
  };
}

function lerAba(wb, nomeAba) {
  const idx = wb.SheetNames.findIndex((n) => n.trim().toLowerCase() === nomeAba.toLowerCase());
  if (idx < 0) return [];
  const ws = wb.Sheets[wb.SheetNames[idx]];
  // Importa xlsx dinamicamente
  return ws;
}

async function lerPlanilhaVeiculos() {
  if (!SHARE_URL) return { locados: [], proprios: [], erro: 'VEICULOS_SHARE_URL não configurada.' };

  try {
    const { downloadWorkbookByShareUrl } = await import('./sharepoint.js');
    const buffer = await downloadWorkbookByShareUrl(SHARE_URL);

    // Usa xlsx (já dependência do projeto via xlsx-mini no frontend, mas no server usamos a lib diretamente)
    const { read, utils } = await import('xlsx');
    const wb = read(buffer, { type: 'buffer' });

    const locados = [];
    const proprios = [];

    // Aba "Locados"
    const nomeLocados = wb.SheetNames.find((n) => /locados/i.test(n));
    if (nomeLocados) {
      const rows = utils.sheet_to_json(wb.Sheets[nomeLocados], { header: 1, defval: null });
      // pula cabeçalho (linha 0) e linha em branco de totais
      for (let i = 1; i < rows.length; i++) {
        const v = parseLocado(rows[i]);
        if (v) locados.push(v);
      }
    }

    // Aba "Próprios"
    const nomeProprios = wb.SheetNames.find((n) => /pr.prios/i.test(n));
    if (nomeProprios) {
      const rows = utils.sheet_to_json(wb.Sheets[nomeProprios], { header: 1, defval: null });
      for (let i = 1; i < rows.length; i++) {
        const v = parseProprio(rows[i]);
        if (v) proprios.push(v);
      }
    }

    return { locados, proprios, erro: null };
  } catch (err) {
    console.error('[frota] planilha veículos:', err?.message || err);
    return { locados: [], proprios: [], erro: `Não foi possível carregar a planilha de veículos: ${err?.message || err}` };
  }
}

async function getVeiculos() {
  const agora = Date.now();
  if (cacheVeiculos && agora - cacheVeiculosAt < CACHE_TTL_MS) return cacheVeiculos;
  const dados = await lerPlanilhaVeiculos();
  cacheVeiculos = dados;
  cacheVeiculosAt = agora;
  return dados;
}

// --------------------------------------------------------------------------
// Agregações para indicadores
// --------------------------------------------------------------------------

function agrupar(lista, campo) {
  const acc = {};
  for (const v of lista) {
    const k = v[campo] || 'Outros';
    acc[k] = (acc[k] || 0) + 1;
  }
  return Object.entries(acc)
    .sort((a, b) => b[1] - a[1])
    .map(([chave, qtd]) => ({ chave, qtd }));
}

function somarValor(lista, campo) {
  return lista.reduce((s, v) => s + (v[campo] ?? 0), 0);
}

// Agrupa somando valor (além da quantidade) — usado nos cards da aba Locação.
function agruparComValor(lista, campoChave, campoValor) {
  const acc = {};
  for (const v of lista) {
    const k = v[campoChave] || 'Outros';
    if (!acc[k]) acc[k] = { qtd: 0, valor: 0 };
    acc[k].qtd += 1;
    acc[k].valor += v[campoValor] ?? 0;
  }
  return Object.entries(acc)
    .sort((a, b) => b[1].valor - a[1].valor)
    .map(([chave, o]) => ({ chave, qtd: o.qtd, valor: o.valor }));
}

// --------------------------------------------------------------------------
// Ponto de entrada principal
// --------------------------------------------------------------------------

/** Indicadores só com o cadastro da frota (locação do Financeiro desligada). */
export function indicadoresDoCadastro(itens) {
  const locados = itens.filter((v) => v.propriedade === 'LOCADO');
  const proprios = itens.filter((v) => v.propriedade === 'PRÓPRIO');
  return {
    totalVeiculos: itens.length,
    totalLocados: locados.length,
    totalProprios: proprios.length,
    valorImobilizado: somarValor(proprios, 'valorNfFipe'),
    porTipo: agrupar(itens, 'categoria'),
  };
}

async function fetchFrotaDoCadastro(periodo) {
  const [frota, abastecimento] = await Promise.all([
    carregarFrota().catch((err) => {
      console.error('[frota] cadastro:', err?.message || err);
      return { itens: null };
    }),
    fetchAbastecimento(periodo).catch((err) => ({ disponivel: false, motivo: String(err?.message || err) })),
  ]);
  return {
    geradoEm: new Date().toISOString(),
    erroVeiculos: frota.itens ? null : 'Não foi possível ler o cadastro de veículos agora.',
    indicadores: frota.itens ? indicadoresDoCadastro(frota.itens) : {},
    abastecimento,
  };
}

export async function fetchFrota(periodo = '30dias') {
  if (!LOCACAO_DO_FINANCEIRO) return fetchFrotaDoCadastro(periodo);
  const [veiculos, abastecimento, custosFixos] = await Promise.all([
    getVeiculos(),
    fetchAbastecimento(periodo).catch((err) => ({ disponivel: false, motivo: String(err?.message || err) })),
    // Locação pelo Custos Fixos (null = não configurado → usa a planilha).
    carregarLocacao().catch((err) => {
      console.error('[frota] Custos Fixos:', err?.message || err);
      return { erro: 'Não foi possível ler as locações do Custos Fixos agora; mostrando a planilha.' };
    }),
  ]);

  const cf = custosFixos && !custosFixos.erro ? custosFixos : null;
  const { proprios, erro: erroVeiculos } = veiculos;
  const locados = cf ? cf.veiculos : veiculos.locados;
  const todos = [...locados, ...proprios];

  // Totais de locação
  const custoLocacaoMensal = somarValor(locados, 'valorMensal');
  const valorImobilizado = somarValor(proprios, 'valorPatrimonio');

  // Agrupamentos para indicadores
  const porTipo = agrupar(todos, 'tipo');
  const porLocadora = agrupar(locados, 'locadora');
  const porTipoLocado = agrupar(locados, 'tipo');
  const porTipoProprio = agrupar(proprios, 'tipo');

  // Com valor — para os cards/barras da aba Locação
  const porTipoLocadoValor = agruparComValor(locados, 'tipo', 'valorMensal');
  const porLocadoraValor = agruparComValor(locados, 'locadora', 'valorMensal');
  const qtdLocadoras = new Set(locados.map((v) => v.locadora).filter(Boolean)).size;

  return {
    geradoEm: new Date().toISOString(),
    erroVeiculos,
    indicadores: {
      totalVeiculos: todos.length,
      totalLocados: locados.length,
      totalProprios: proprios.length,
      custoLocacaoMensal,
      valorImobilizado,
      porTipo,
      porLocadora,
      porTipoLocado,
      porTipoProprio,
    },
    locacao: cf || {
      fonte: 'planilha',
      erroCustosFixos: custosFixos?.erro || null,
      veiculos: locados,
      custoTotal: custoLocacaoMensal,
      valorMedio: locados.length ? custoLocacaoMensal / locados.length : 0,
      qtdLocadoras,
      porTipo: porTipoLocadoValor,
      porLocadora: porLocadoraValor,
    },
    abastecimento,
  };
}
