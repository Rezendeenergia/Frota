// Plano de manutenção: preventivas por veículo, por KM, horas (horímetro) ou dias.
//
// Cada item guarda o intervalo e a última execução; o sistema calcula o
// próximo vencimento comparando com o KM/horímetro atual (último informado no
// abastecimento, tabela requests do Abast) e com a data de hoje. Para o
// calendário, o vencimento por KM/horas vira uma data estimada pela média de
// uso dos últimos 60 dias.
//
// "Gerar OS" abre uma OS preventiva ligada ao item; quando ela é concluída, a
// última execução do item é atualizada sozinha (ver manutencaoOs.js).
//
// Alerta diário: POST /api/frota/plano/alerta com o cabeçalho
// X-Cron-Token = FROTA_CRON_TOKEN (GitHub Actions, .github/workflows/alerta-plano.yml).
// Destinatários: FROTA_EMAIL_PLANO.
//
// Banco: frota_plano_itens (database/005_frota_plano.sql).

import express from 'express';
import { lerPlanilhaModelo, planilhaExemplo } from './planilhaModelo.js';
import crypto from 'node:crypto';
import {
  sb, sbTodos, q, texto, dataIso, numero, hojeSantarem, placaLimpa,
  enviarEmail, escHtml, dataBr,
} from './frotaComum.js';
import { identificar, placaDe } from './veiculoId.js';
import { ehSolicitante, exigir } from './acessos.js';

export const SERVICOS_SUGERIDOS = [
  'Troca de óleo do motor e filtro',
  'Filtro de ar',
  'Filtro de combustível',
  'Revisão geral',
  'Alinhamento e balanceamento',
  'Rodízio de pneus',
  'Pastilhas e lonas de freio',
  'Fluido de freio',
  'Líquido de arrefecimento',
  'Correia dentada / acessórios',
  'Óleo da transmissão / diferencial',
  'Lubrificação (graxa)',
  'Bateria',
  'Tacógrafo (aferição)',
  'Extintor',
];

const podeGerir = ehSolicitante;
const DIA_MS = 86400000;

function erroUso(msg, status = 400) { return Object.assign(new Error(msg), { status, uso: true }); }
function falha(res, err, contexto) {
  if (err?.uso) return res.status(err.status).json({ erro: err.message });
  if (/checklist/.test(String(err?.message))) return res.status(503).json({ erro: 'Falta aplicar o SQL 009 no banco para salvar a lista de checagem.' });
  console.error(`[plano] ${contexto}:`, err?.message || err);
  res.status(err?.status || 502).json({ erro: err?.status === 503 ? err.message : `Falha ao ${contexto}. Tente de novo.` });
}
function idValido(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw erroUso('Item inválido.');
  return n;
}
const somarDias = (iso, dias) => new Date(Date.parse(`${iso}T12:00:00Z`) + Math.round(dias) * DIA_MS).toISOString().slice(0, 10);
const diasEntre = (de, ate) => Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / DIA_MS);

// ---------------- Uso atual de cada veículo ----------------

/** Horas por dia usadas para máquinas sem média informada. */
export const HORAS_DIA_PADRAO = 8;
/** Quantas horas (máquinas) antes do vencimento a revisão aparece como "cotar e comprar". */
export const AVISO_HORAS_PADRAO = 50;

/**
 * Categoria do veículo para o plano:
 *   maquina  — conta por horímetro (escavadeira, retro, trator, carregadeira, gerador)
 *   caminhao — conta por KM; manutenção agendada no retorno da operação
 *   leve     — carro, caminhonete, moto, quadriciclo: KM ou retorno da operação
 *   embarcacao / outro
 */
export function categoriaVeiculo(v = {}) {
  const tipo = String(v.type || v.tipo || '').toUpperCase().trim();
  const desc = `${v.brand || ''} ${v.model || v.modelo || ''}`.toUpperCase();
  const placa = String(v.plate || v.placa || '').toUpperCase();
  if (['RETROESCAVADEIRA', 'TRATOR', 'ESCAVADEIRA', 'MÁQUINA', 'MAQUINA', 'GERADOR', 'PÁ CARREGADEIRA', 'PA CARREGADEIRA'].includes(tipo)
    || /ESCAVADEIRA|CARREGADEIRA|TRATOR|RETRO|MOTONIVELADORA|ROLO COMPACT|CAT 320|CAT 416|FARMALL/.test(desc)
    || /^(PC|PM|PAC|RET|TRAT|TRA)\d/.test(placa)) return 'maquina';
  // Barco cadastrado com outro tipo (ex.: "SCANIA 829HP" como 4X4).
  if (['EMBARCAÇÃO', 'EMBARCACAO'].includes(tipo) || /NAVIO|LANCHA|BALSA|\b\d+ ?HP\b/.test(`${desc} ${placa}`)) return 'embarcacao';
  // Caminhão cadastrado com outro tipo (ex.: VW 31.280 como 4X4, Volvo NL12 como OUTRO).
  if (['CAMINHÃO', 'CAMINHAO'].includes(tipo) || /CARGO ?\d|TECTOR|\b\d{2}\.\d{3}\b|VOLVO NL|ATEGO|ACCELO|CONSTELLATION/.test(desc)) return 'caminhao';
  if (['4X4', 'PICK UP', 'PICKUP', 'LEVE', 'MOTO', 'QUADRICICLO', 'CARRO'].includes(tipo)) return 'leve';
  return 'outro';
}

/**
 * KM e horímetro atuais por placa e média de uso por dia.
 *
 * Fontes: abastecimento (`requests`), leituras informadas na tela
 * (`frota_leituras`) e, para o KM, o cadastro do veículo (vehicles.km).
 * Valor atual: a leitura da tela mais recente vale como correção; depois dela,
 * o maior valor informado (evita digitação errada para baixo).
 * Média por dia: a informada para o veículo (`frota_veiculo_uso`) vale mais que
 * a calculada pelos últimos 60 dias.
 */
export function calcularUso(requests, veiculos, hoje = hojeSantarem(), leituras = [], medias = []) {
  const uso = {};
  const inicio = somarDias(hoje, -60);
  const novo = () => ({ km: null, kmData: null, kmFonte: null, horimetro: null, horimetroData: null, horimetroFonte: null,
    kmDia: null, horasDia: null, kmDiaCalc: null, horasDiaCalc: null, kmDiaInformado: null, horasDiaInformado: null, _km: [], _h: [] });
  for (const v of veiculos || []) {
    const p = placaLimpa(v.plate);
    if (!p) continue;
    uso[p] = novo();
    uso[p].categoria = categoriaVeiculo(v);
    if (Number.isFinite(Number(v.km)) && v.km !== null) { uso[p].km = Number(v.km); uso[p].kmFonte = 'cadastro'; }
  }
  const ponto = (p, dia, km, h, manual) => {
    uso[p] ||= novo();
    if (km !== null && Number.isFinite(km) && km >= 0 && km < 5_000_000 && (manual || km > 0)) uso[p]._km.push([dia, km, manual]);
    if (h !== null && Number.isFinite(h) && h >= 0 && (manual || h > 0)) uso[p]._h.push([dia, h, manual]);
  };
  for (const r of requests || []) {
    const p = placaLimpa(r.plate);
    const dia = String(r.created_at || r.date || '').slice(0, 10);
    if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(dia)) continue;
    ponto(p, dia, Number(r.km), numero(r.horimetre), false);
  }
  for (const l of leituras || []) {
    const p = placaLimpa(l.placa);
    const dia = String(l.data || '').slice(0, 10);
    if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(dia)) continue;
    ponto(p, dia, l.km === null || l.km === undefined ? null : Number(l.km), l.horimetro === null || l.horimetro === undefined ? null : Number(l.horimetro), true);
  }
  // Valor atual + pontos válidos (descarta, antes da última leitura da tela, os maiores que ela).
  const atual = (pts) => {
    if (!pts.length) return null;
    const ord = [...pts].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[2] - b[2]));
    const manuais = ord.filter((x) => x[2]);
    const ultM = manuais[manuais.length - 1];
    if (!ultM) {
      const max = Math.max(...ord.map((x) => x[1]));
      return { valor: max, data: ord[ord.length - 1][0], fonte: 'abastecimento', pts: ord };
    }
    const depois = ord.filter((x) => x[0] > ultM[0] && x[1] >= ultM[1]);
    const validos = ord.filter((x) => x[0] > ultM[0] ? x[1] >= ultM[1] : x[1] <= ultM[1]);
    if (!depois.length) return { valor: ultM[1], data: ultM[0], fonte: 'leitura', pts: validos };
    const max = Math.max(...depois.map((x) => x[1]));
    return { valor: max, data: depois[depois.length - 1][0], fonte: 'abastecimento', pts: validos };
  };
  const ritmo = (pts) => {
    const rec = pts.filter(([d]) => d >= inicio);
    if (rec.length < 2) return null;
    const [d0, v0] = rec[0]; const [d1, v1] = rec[rec.length - 1];
    const dias = diasEntre(d0, d1);
    return dias >= 7 && v1 > v0 ? Math.round(((v1 - v0) / dias) * 10) / 10 : null;
  };
  const porPlaca = Object.fromEntries((medias || []).map((m) => [placaLimpa(m.placa), m]));
  for (const [p, u] of Object.entries(uso)) {
    const k = atual(u._km);
    if (k) { u.km = k.valor; u.kmData = k.data; u.kmFonte = k.fonte; u.kmDiaCalc = ritmo(k.pts); }
    const h = atual(u._h);
    if (h) { u.horimetro = h.valor; u.horimetroData = h.data; u.horimetroFonte = h.fonte; u.horasDiaCalc = ritmo(h.pts); }
    const m = porPlaca[p];
    u.kmDiaInformado = m?.km_dia != null ? Number(m.km_dia) : null;
    u.horasDiaInformado = m?.horas_dia != null ? Number(m.horas_dia) : null;
    u.kmDia = u.kmDiaInformado ?? u.kmDiaCalc;
    // Máquina: a média informada ou o padrão de 8 h/dia (o horímetro do abastecimento é pouco confiável).
    if (u.horasDiaInformado != null) { u.horasDia = u.horasDiaInformado; u.horasDiaFonte = 'informada'; }
    else if (u.categoria === 'maquina') { u.horasDia = HORAS_DIA_PADRAO; u.horasDiaFonte = 'padrao'; }
    else if (u.horasDiaCalc != null) { u.horasDia = u.horasDiaCalc; u.horasDiaFonte = 'calculada'; }
    else { u.horasDia = null; u.horasDiaFonte = null; }
    delete u._km; delete u._h;
  }
  return uso;
}

/**
 * Situação de um item do plano.
 *   vencido  — algum gatilho passou
 *   proximo  — algum gatilho dentro do aviso
 *   em_dia
 *   sem_base — falta a última execução (ou o KM/horímetro atual) para calcular
 * `previsto` = data prevista do vencimento mais próximo (KM/horas viram data pela média de uso).
 */
/**
 * Quanto falta (KM ou horas) e a data prevista. Com média por dia, o valor
 * lido é projetado até hoje (a máquina continuou trabalhando desde a leitura)
 * e a data prevista conta a partir do dia da leitura.
 */
export function projetar(prox, valor, dataLeitura, porDia, hoje = hojeSantarem(), casas = 0) {
  const arred = (n) => Math.round(n * 10 ** casas) / 10 ** casas;
  const base = dataLeitura && dataLeitura <= hoje ? dataLeitura : hoje;
  const faltaLida = arred(prox - valor);
  if (!porDia) return { falta: faltaLida, faltaLida, estimado: false, previsto: null };
  const andou = porDia * diasEntre(base, hoje);
  return {
    falta: arred(prox - valor - andou),
    faltaLida,
    estimado: andou > 0,
    previsto: somarDias(base, Math.max(faltaLida, 0) / porDia),
  };
}

export function situacaoItem(item, u = {}, hoje = hojeSantarem()) {
  const gat = [];
  if (item.intervalo_dias) {
    if (item.ultima_data) {
      const prox = somarDias(item.ultima_data, item.intervalo_dias);
      const falta = diasEntre(hoje, prox);
      gat.push({ tipo: 'dias', proximo: prox, falta, aviso: item.aviso_dias ?? 15, previsto: prox, texto: `${dataBr(prox)}` });
    } else gat.push({ tipo: 'dias', semBase: true, falta: 'ultima' });
  }
  if (item.intervalo_km) {
    if (item.ultimo_km !== null && item.ultimo_km !== undefined && u.km !== null && u.km !== undefined) {
      const prox = Number(item.ultimo_km) + Number(item.intervalo_km);
      const aviso = item.aviso_km ?? 1000;
      gat.push({ tipo: 'km', proximo: prox, ...projetar(prox, u.km, u.kmData, u.kmDia, hoje, 0), aviso, cotar: projetar(prox - aviso, u.km, u.kmData, u.kmDia, hoje, 0).previsto, texto: `${prox.toLocaleString('pt-BR')} km` });
    } else gat.push({ tipo: 'km', semBase: true, falta: item.ultimo_km == null ? 'ultima' : 'atual' });
  }
  if (item.intervalo_horas) {
    if (item.ultimo_horimetro !== null && item.ultimo_horimetro !== undefined && u.horimetro !== null && u.horimetro !== undefined) {
      const prox = Number(item.ultimo_horimetro) + Number(item.intervalo_horas);
      const aviso = Number(item.aviso_horas ?? AVISO_HORAS_PADRAO);
      gat.push({ tipo: 'horas', proximo: prox, ...projetar(prox, u.horimetro, u.horimetroData, u.horasDia, hoje, 1), aviso, cotar: projetar(prox - aviso, u.horimetro, u.horimetroData, u.horasDia, hoje, 1).previsto, texto: `${prox.toLocaleString('pt-BR')} h` });
    } else gat.push({ tipo: 'horas', semBase: true, falta: item.ultimo_horimetro == null ? 'ultima' : 'atual' });
  }
  const calc = gat.filter((g) => !g.semBase);
  let situacao = 'em_dia';
  if (!calc.length) situacao = 'sem_base';
  else if (calc.some((g) => g.falta <= 0)) situacao = 'vencido';
  else if (calc.some((g) => g.falta <= g.aviso)) situacao = 'proximo';
  const datas = calc.map((g) => g.previsto).filter(Boolean).sort();
  const cotar = calc.map((g) => g.cotar).filter(Boolean).sort();
  return { situacao, gatilhos: gat, previsto: datas[0] || null, cotar: cotar[0] || null };
}

/** Veículos + uso atual (abastecimento, leituras da tela e médias informadas). */
export async function carregarUso(hoje = hojeSantarem()) {
  const opcional = (p) => p.catch((e) => { console.warn('[plano] tabela do SQL 008 indisponível:', e?.message || e); return []; });
  const [veiculos, requests, leituras, medias] = await Promise.all([
    sb('/rest/v1/vehicles?select=plate,model,brand,sector,km,status,type&limit=2000'),
    sbTodos(`/rest/v1/requests?select=plate,km,horimetre,created_at,date&created_at=gte.${somarDias(hoje, -400)}&order=created_at.asc,id.asc`),
    opcional(sbTodos(`/rest/v1/frota_leituras?select=placa,data,km,horimetro&data=gte.${somarDias(hoje, -400)}&order=data.asc,id.asc`)),
    opcional(sb('/rest/v1/frota_veiculo_uso?select=placa,horas_dia,km_dia&limit=5000')),
  ]);
  return { veiculos, uso: calcularUso(requests, veiculos, hoje, leituras, medias) };
}

export async function carregarPlano({ placa = '', incluirInativos = false } = {}) {
  const hoje = hojeSantarem();
  const filtros = [];
  if (placa) filtros.push(`placa=eq.${q(placa)}`);
  if (!incluirInativos) filtros.push('ativo=is.true');
  const [itens, { veiculos, uso }] = await Promise.all([
    sbTodos(`/rest/v1/frota_plano_itens?select=*${filtros.length ? '&' + filtros.join('&') : ''}&order=placa.asc,id.asc`),
    carregarUso(hoje),
  ]);
  const info = Object.fromEntries((veiculos || []).map((v) => [placaLimpa(v.plate), { modelo: [v.brand, v.model].filter(Boolean).join(' '), setor: v.sector || '', tipo: v.type || '' }]));
  return {
    hoje,
    veiculos,
    uso,
    itens: itens.map((it) => ({ ...it, ...situacaoItem(it, uso[it.placa] || {}, hoje), veiculo: info[it.placa] || null, uso: uso[it.placa] || null })),
  };
}

function validarItem(c, { parcial = false } = {}) {
  const erros = [];
  const servico = texto(c.servico, 150);
  if (!parcial && !servico) erros.push('Informe o serviço.');
  const inteiro = (v, rot, max) => {
    const n = numero(v);
    if (n === null) return null;
    if (Number.isNaN(n) || n <= 0 || n > max) { erros.push(`${rot} inválido.`); return null; }
    return Math.round(n);
  };
  const decimal = (v, rot, max) => {
    const n = numero(v);
    if (n === null) return null;
    if (Number.isNaN(n) || n < 0 || n > max) { erros.push(`${rot} inválido.`); return null; }
    return Math.round(n * 10) / 10;
  };
  const dados = {
    servico,
    intervalo_km: inteiro(c.intervalo_km, 'Intervalo de KM', 1_000_000),
    intervalo_horas: decimal(c.intervalo_horas, 'Intervalo de horas', 100_000),
    intervalo_dias: inteiro(c.intervalo_dias, 'Intervalo de dias', 3650),
    aviso_km: inteiro(c.aviso_km, 'Aviso de KM', 1_000_000) ?? 1000,
    aviso_horas: decimal(c.aviso_horas, 'Aviso de horas', 100_000) ?? 50,
    aviso_dias: inteiro(c.aviso_dias, 'Aviso de dias', 3650) ?? 15,
    ultima_data: null,
    ultimo_km: null,
    ultimo_horimetro: decimal(c.ultimo_horimetro, 'Horímetro da última', 1_000_000),
    obs: texto(c.obs, 500) || null,
  };
  if (dados.intervalo_horas === 0) dados.intervalo_horas = null;
  if (c.checklist !== undefined) dados.checklist = limparChecklist(c.checklist);
  if (!dados.intervalo_km && !dados.intervalo_horas && !dados.intervalo_dias)
    erros.push('Informe pelo menos um intervalo (KM, horas ou dias).');
  else if (ehDiaria(dados))
    erros.push('Serviço de 10 h (todo dia) é checagem diária: cadastre no modelo da máquina como “Checagem diária”, não no plano.');
  if (c.ultima_data) {
    dados.ultima_data = dataIso(c.ultima_data);
    if (!dados.ultima_data) erros.push('Data da última execução inválida.');
    else if (dados.ultima_data > hojeSantarem()) erros.push('A última execução não pode ser no futuro.');
  }
  const uk = numero(c.ultimo_km);
  if (uk !== null) {
    if (Number.isNaN(uk) || uk < 0 || uk > 10_000_000) erros.push('KM da última execução inválido.');
    else dados.ultimo_km = Math.round(uk);
  }
  return { erros, dados };
}

/** Lista de checagem: textos únicos, sem vazios (aceita lista ou texto com uma linha por item). */
export function limparChecklist(v) {
  const bruto = Array.isArray(v) ? v : String(v ?? '').split(/\r?\n/);
  const vistos = new Set(); const lista = [];
  for (const x of bruto) {
    const s = texto(x, 200);
    const k = s.toLowerCase();
    if (!s || vistos.has(k)) continue;
    vistos.add(k); lista.push(s);
    if (lista.length >= 200) break;
  }
  return lista;
}

/**
 * Linhas do checklist de uma OS gerada pelo plano: só os serviços da revisão
 * (cada um com a sua lista, ou ele mesmo se não tiver lista). Os itens
 * "quando necessário" do modelo não entram sozinhos (o gestor inclui na OS se
 * precisar) e as checagens diárias ficam só no celular (checagemDiaria.js).
 */
export function montarChecklistOs(itens) {
  const linhas = []; const vistos = new Set();
  const add = (item, grupo) => {
    const k = `${grupo}|${item}`.toLowerCase();
    if (vistos.has(k)) return;
    vistos.add(k); linhas.push({ item: texto(item, 200), grupo: texto(grupo, 150) || null, ordem: linhas.length + 1 });
  };
  for (const it of itens) {
    const lista = Array.isArray(it.checklist) ? it.checklist : [];
    if (lista.length) lista.forEach((x) => add(x, it.servico));
    else add(it.servico, 'Serviços do plano');
  }
  return linhas;
}

/** Grava o checklist da OS (antes do SQL 009 só avisa no log). */
export async function gravarChecklistOs(osId, itens) {
  try {
    const linhas = montarChecklistOs(itens).map((l) => ({ ...l, os_id: osId }));
    if (linhas.length) await sb('/rest/v1/frota_os_checklist', { method: 'POST', body: linhas });
    return linhas.length;
  } catch (e) {
    console.warn('[plano] checklist da OS não gravado:', e?.message || e);
    return 0;
  }
}

/**
 * Serviço que se repete a cada 24 h ou menos (as de 10 h do fabricante) é
 * checagem diária: fica no celular do operador, não vira serviço do plano.
 */
export const LIMITE_DIARIA_HORAS = 24;
export function ehDiaria(it) {
  const h = Number(it?.intervalo_horas) || 0; const d = Number(it?.intervalo_dias) || 0;
  if (Number(it?.intervalo_km)) return false;
  return (h > 0 && h <= LIMITE_DIARIA_HORAS && (!d || d <= 1)) || (!h && d === 1);
}

// ---------------- Alerta por e-mail ----------------

export async function enviarAlertaPlano(base) {
  const { hoje, itens } = await carregarPlano();
  const vencidos = itens.filter((i) => i.situacao === 'vencido');
  const proximos = itens.filter((i) => i.situacao === 'proximo');
  if (!vencidos.length && !proximos.length) return { enviado: false, vencidos: 0, proximos: 0 };
  const falta = (i) => i.gatilhos.filter((g) => !g.semBase).map((g) =>
    g.tipo === 'dias' ? (g.falta <= 0 ? `venceu em ${dataBr(g.proximo)}` : `vence em ${dataBr(g.proximo)}`)
      : g.tipo === 'km' ? (g.falta <= 0 ? `passou ${Math.abs(g.falta).toLocaleString('pt-BR')} km` : `faltam ${g.falta.toLocaleString('pt-BR')} km`)
        : (g.falta <= 0 ? `passou ${Math.abs(g.falta)} h` : `faltam ${g.falta} h`)).join(' · ');
  const ident = {};
  for (const i of [...vencidos, ...proximos]) ident[i.placa] ||= await identificar(i.placa);
  const tabela = (lista, cor) => `<table cellpadding="6" style="border-collapse:collapse;width:100%">
    <tr style="background:#f4f4f6"><th align="left">Veículo</th><th align="left">Serviço</th><th align="left">Situação</th><th align="left">OS</th></tr>
    ${lista.map((i) => `<tr><td style="border-bottom:1px solid #eee"><b>${escHtml(ident[i.placa].curto)}</b><br><span style="color:#667;font-size:12px">${escHtml([ident[i.placa].modelo, ident[i.placa].cor].filter(Boolean).join(' · '))}</span></td>
      <td style="border-bottom:1px solid #eee">${escHtml(i.servico)}</td>
      <td style="border-bottom:1px solid #eee;color:${cor}">${escHtml(falta(i))}</td>
      <td style="border-bottom:1px solid #eee">${i.os_aberta_id ? 'aberta' : '—'}</td></tr>`).join('')}</table>`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1d2433">
    <h2 style="color:#F7931E;margin:0 0 6px">Plano de manutenção — ${dataBr(hoje)}</h2>
    <p>${vencidos.length} vencida(s) e ${proximos.length} próxima(s) do vencimento.</p>
    ${vencidos.length ? `<h3 style="color:#c0392b">Vencidas</h3>${tabela(vencidos, '#c0392b')}` : ''}
    ${proximos.length ? `<h3 style="color:#b7791f">Próximas</h3>${tabela(proximos, '#b7791f')}` : ''}
    <p><a href="${escHtml(base)}/frota?aba=manutencao&sub=plano">Abrir o plano na Central da Frota</a></p></div>`;
  const enviado = await enviarEmail({
    para: process.env.FROTA_EMAIL_PLANO,
    assunto: `Plano de manutenção: ${vencidos.length} vencida(s), ${proximos.length} próxima(s)`,
    html,
    tipo: 'plano_alerta',
  });
  return { enviado, vencidos: vencidos.length, proximos: proximos.length };
}

function tokenValido(req) {
  const esperado = process.env.FROTA_CRON_TOKEN || '';
  const recebido = String(req.get('x-cron-token') || '');
  if (!esperado || recebido.length !== esperado.length) return false;
  return crypto.timingSafeEqual(Buffer.from(recebido), Buffer.from(esperado));
}

// ---------------- Rotas ----------------

export function registrarPlano(r, autenticar) {
  const json = express.json({ limit: '200kb' });
  const gestor = exigir(podeGerir, 'Só o setor de frota pode mexer no plano.');

  // Alerta diário (chamado pelo agendador com token; ou por um gestor logado).
  r.post('/plano/alerta', async (req, res, next) => {
    if (tokenValido(req)) return next();
    return autenticar(req, res, () => gestor(req, res, next));
  }, async (req, res) => {
    try {
      const base = process.env.FROTA_URL_PUBLICA || `${req.protocol}://${req.get('host')}`;
      res.json(await enviarAlertaPlano(base));
    } catch (err) { falha(res, err, 'enviar o alerta do plano'); }
  });

  r.get('/plano', autenticar, async (req, res) => {
    try {
      const dados = await carregarPlano({ placa: placaLimpa(req.query.placa), incluirInativos: req.query.inativos === '1' });
      const hoje = dados.hoje;
      const [catalogo, agendamentos, feitas] = await Promise.all([
        sb('/rest/v1/frota_plano_modelo_itens?select=servico&order=servico.asc&limit=3000').catch(() => []),
        sb(`/rest/v1/frota_agendamentos?select=*&status=neq.cancelado&data=gte.${somarDias(hoje, -60)}&order=data.asc&limit=2000`).catch(() => null), // null = falta o SQL 010
        sb(`/rest/v1/frota_os?select=placa,data_conclusao&tipo=eq.preventiva&status=eq.concluida&data_conclusao=gte.${somarDias(hoje, -365)}&order=data_conclusao.desc&limit=5000`).catch(() => []),
      ]);
      const ultimaFeita = {};
      // "Feita" = OS preventiva concluída (a última execução dos itens também recebe a base inicial, então não serve aqui).
      for (const o of feitas || []) if (!ultimaFeita[o.placa] || o.data_conclusao > ultimaFeita[o.placa]) ultimaFeita[o.placa] = o.data_conclusao;
      const frota = (dados.veiculos || [])
        .filter((v) => v.plate && String(v.status || '').toLowerCase() !== 'inativo' && String(v.type || '').toUpperCase() !== 'BOMBONA')
        .map((v) => {
          const placa = placaLimpa(v.plate);
          return { placa, modelo: [v.brand, v.model].filter(Boolean).join(' '), tipo: v.type || '', setor: v.sector || '',
            categoria: categoriaVeiculo(v), uso: dados.uso[placa] || null, ultimaFeita: ultimaFeita[placa] || null };
        });
      delete dados.veiculos; delete dados.uso;
      const sugestoes = [...new Set([...SERVICOS_SUGERIDOS, ...(catalogo || []).map((x) => x.servico),
        ...dados.itens.flatMap((i) => (Array.isArray(i.checklist) ? i.checklist : []))])];
      res.json({ ...dados, frota, agendamentos, servicos: SERVICOS_SUGERIDOS, sugestoes, podeGerir: podeGerir(req.usuario.email) });
    } catch (err) { falha(res, err, 'carregar o plano'); }
  });

  // Novo item; aceita várias placas de uma vez (mesmo serviço para a frota toda).
  r.post('/plano', autenticar, gestor, json, async (req, res) => {
    try {
      const c = req.body || {};
      const placas = [...new Set([].concat(c.placas || c.placa || []).map(placaLimpa).filter(Boolean))];
      const { erros, dados } = validarItem(c);
      if (!placas.length) erros.unshift('Escolha pelo menos uma placa.');
      if (placas.length > 300) erros.push('No máximo 300 placas por vez.');
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });
      const agora = new Date().toISOString();
      const linhas = placas.map((placa) => ({ ...dados, placa, criado_por: req.usuario.email, atualizado_em: agora }));
      const criados = await sb('/rest/v1/frota_plano_itens?select=id,placa', { method: 'POST', headers: { Prefer: 'return=representation' }, body: linhas });
      res.status(201).json({ criados: criados?.length || 0 });
    } catch (err) { falha(res, err, 'salvar o plano'); }
  });

  r.post('/plano/:id/editar', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const { erros, dados } = validarItem(req.body || {});
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });
      const [it] = (await sb(`/rest/v1/frota_plano_itens?id=eq.${id}&select=id`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { ...dados, atualizado_em: new Date().toISOString() },
      })) || [];
      if (!it) throw erroUso('Item não encontrado.', 404);
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'salvar o item'); }
  });

  // Registrar execução feita sem OS (ou para dar a base inicial do plano).
  r.post('/plano/:id/executado', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const data = dataIso(req.body?.data);
      if (!data) throw erroUso('Informe a data da execução.');
      if (data > hojeSantarem()) throw erroUso('A data não pode ser no futuro.');
      const km = numero(req.body?.km); const h = numero(req.body?.horimetro);
      if (Number.isNaN(km) || (km !== null && (km < 0 || km > 10_000_000))) throw erroUso('KM inválido.');
      if (Number.isNaN(h) || (h !== null && (h < 0 || h > 1_000_000))) throw erroUso('Horímetro inválido.');
      const [it] = (await sb(`/rest/v1/frota_plano_itens?id=eq.${id}&select=id`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' },
        body: { ultima_data: data, ultimo_km: km === null ? null : Math.round(km), ultimo_horimetro: h, atualizado_em: new Date().toISOString() },
      })) || [];
      if (!it) throw erroUso('Item não encontrado.', 404);
      await desativarUnicos([id]);
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'registrar a execução'); }
  });

  registrarModelosELeituras(r, autenticar, gestor, json);

  r.post('/plano/:id/ativo', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      await sb(`/rest/v1/frota_plano_itens?id=eq.${id}`, { method: 'PATCH', body: { ativo: !!req.body?.ativo, atualizado_em: new Date().toISOString() } });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'atualizar o item'); }
  });

  // Abre a OS preventiva do item (etapa 1 já preenchida).
  r.post('/plano/:id/gerar-os', autenticar, gestor, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const [it] = (await sb(`/rest/v1/frota_plano_itens?id=eq.${id}&select=*`)) || [];
      if (!it) throw erroUso('Item não encontrado.', 404);
      if (it.os_aberta_id) {
        const [aberta] = (await sb(`/rest/v1/frota_os?id=eq.${it.os_aberta_id}&status=in.(cotacao,pagamento,execucao)&select=id,numero`)) || [];
        if (aberta) return res.json({ os: aberta, jaExistia: true });
      }
      const { itens } = await carregarPlano({ placa: it.placa });
      const atual = itens.find((x) => x.id === id)?.uso || {};
      const [veic] = (await sb(`/rest/v1/vehicles?plate=eq.${q(it.placa)}&select=sector&limit=1`)) || [];
      const [os] = await sb('/rest/v1/frota_os?select=id,numero', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: {
          placa: it.placa, tipo: 'preventiva', descricao: `Plano de manutenção: ${it.servico}`,
          data_entrada: hojeSantarem(), km: atual.km ?? null, horimetro: atual.horimetro ?? null,
          centro_custo: veic?.sector || null, criado_por: req.usuario.email, plano_item_id: id,
        },
      });
      await Promise.all([
        sb(`/rest/v1/frota_plano_itens?id=eq.${id}`, { method: 'PATCH', body: { os_aberta_id: os.id } }),
        sb('/rest/v1/frota_os_historico', { method: 'POST', body: { os_id: os.id, por: req.usuario.email, acao: 'Abriu a OS pelo plano de manutenção', detalhe: it.servico } }),
        gravarChecklistOs(os.id, [it]),
      ]);
      res.status(201).json({ os });
    } catch (err) { falha(res, err, 'gerar a OS'); }
  });
}


// ---------------- Modelos por tipo, leituras e médias ----------------

const TIPOS_ITEM = ['preventiva', 'diaria', 'condicao'];
const MEDIDAS = ['horas', 'km', 'dias'];

/** Itens "só uma vez" saem do plano depois de feitos (antes do SQL 008 não faz nada). */
async function desativarUnicos(ids) {
  if (!ids.length) return;
  await sb(`/rest/v1/frota_plano_itens?id=in.(${ids.join(',')})&unico=is.true`, { method: 'PATCH', body: { ativo: false } })
    .catch((e) => console.warn('[plano] itens únicos não desativados:', e?.message || e));
}

function listaIds(v, max = 500) {
  const ids = [...new Set([].concat(v || []).map(Number))];
  if (!ids.length || ids.length > max || ids.some((n) => !Number.isInteger(n) || n <= 0)) throw erroUso('Escolha os serviços.');
  return ids;
}

/** Aviso padrão: 10% do intervalo, entre um mínimo e o padrão antigo. */
export function avisoPadrao(intervalo, minimo, maximo) {
  if (!intervalo) return maximo;
  return Math.max(minimo, Math.min(maximo, Math.round(intervalo * 0.1)));
}

/**
 * Base de um item novo criado a partir do modelo.
 *   em_dia — considera que as revisões anteriores foram feitas no prazo
 *            (última = último múltiplo do intervalo até o valor atual; dias = hoje)
 *   vazio  — sem base (só os itens "só uma vez" partem do zero)
 * Retorna null quando o item "só uma vez" já passou (não cria).
 */
export function baseDoItem(mi, { horimetro = null, km = null, hoje = hojeSantarem(), base = 'em_dia' } = {}) {
  const b = { ultima_data: null, ultimo_km: null, ultimo_horimetro: null };
  if (mi.unico) {
    if (mi.intervalo_horas && horimetro !== null && horimetro >= Number(mi.intervalo_horas)) return null;
    if (mi.intervalo_km && km !== null && km >= Number(mi.intervalo_km)) return null;
    if (mi.intervalo_horas) b.ultimo_horimetro = 0;
    if (mi.intervalo_km) b.ultimo_km = 0;
    if (mi.intervalo_dias) b.ultima_data = hoje;
    return b;
  }
  if (base !== 'em_dia') return b;
  if (mi.intervalo_horas && horimetro !== null) b.ultimo_horimetro = Math.floor(horimetro / Number(mi.intervalo_horas)) * Number(mi.intervalo_horas);
  if (mi.intervalo_km && km !== null) b.ultimo_km = Math.floor(km / Number(mi.intervalo_km)) * Number(mi.intervalo_km);
  if (mi.intervalo_dias) b.ultima_data = hoje;
  return b;
}

function validarModelo(c) {
  const erros = [];
  const nome = texto(c.nome, 120);
  if (!nome) erros.push('Dê um nome ao modelo.');
  const medida = MEDIDAS.includes(c.medida) ? c.medida : 'horas';
  const itens = [];
  const lista = Array.isArray(c.itens) ? c.itens : [];
  if (lista.length > 300) erros.push('No máximo 300 serviços por modelo.');
  lista.forEach((x, k) => {
    const servico = texto(x.servico, 150);
    if (!servico) return; // linha em branco
    const tipo = TIPOS_ITEM.includes(x.tipo) ? x.tipo : 'preventiva';
    const n = (v, rot, max, dec) => {
      const v2 = numero(v);
      if (v2 === null) return null;
      if (Number.isNaN(v2) || v2 <= 0 || v2 > max) { erros.push(`${servico}: ${rot} inválido.`); return null; }
      return dec ? Math.round(v2 * 10) / 10 : Math.round(v2);
    };
    const it = {
      servico, grupo: texto(x.grupo, 80) || null, tipo,
      intervalo_km: n(x.intervalo_km, 'KM', 1_000_000), intervalo_horas: n(x.intervalo_horas, 'horas', 100_000, true),
      intervalo_dias: n(x.intervalo_dias, 'dias', 3650), unico: !!x.unico, ordem: (k + 1) * 10,
    };
    if (tipo === 'preventiva' && !it.intervalo_km && !it.intervalo_horas && !it.intervalo_dias)
      erros.push(`${servico}: informe o intervalo (KM, horas ou dias).`);
    if (it.tipo === 'preventiva' && ehDiaria(it)) it.tipo = 'diaria'; // 10 h = checagem diária
    if (Number.isInteger(Number(x.id)) && Number(x.id) > 0) it.id = Number(x.id);
    itens.push(it);
  });
  if (!itens.length) erros.push('Inclua pelo menos um serviço.');
  return { erros, dados: { nome, tipo_veiculo: texto(c.tipo_veiculo, 60) || null, medida, obs: texto(c.obs, 500) || null }, itens };
}

/**
 * Dá base aos serviços do veículo que estão sem última execução, a partir da
 * leitura informada (considera as revisões anteriores em dia). Serviço "só
 * uma vez" que já passou sai do plano.
 */
export async function aplicarBaseSemExecucao(placa, { horimetro = null, km = null, data = hojeSantarem() } = {}) {
  const itens = (await sb(`/rest/v1/frota_plano_itens?placa=eq.${q(placa)}&ativo=is.true&select=id,intervalo_horas,intervalo_km,intervalo_dias,ultimo_horimetro,ultimo_km,ultima_data,unico`)) || [];
  const patches = new Map(); // json do corpo -> ids
  const add = (corpo, id) => { const k = JSON.stringify(corpo); patches.set(k, [...(patches.get(k) || []), id]); };
  let atualizados = 0; let retirados = 0;
  for (const it of itens) {
    const corpo = {};
    let sair = false;
    const passou = (int, v) => int && v !== null && v >= Number(int);
    if (it.unico && ((passou(it.intervalo_horas, horimetro) && !Number(it.ultimo_horimetro)) || (passou(it.intervalo_km, km) && !Number(it.ultimo_km)))) {
      add({ ativo: false }, it.id); retirados++; continue; // "primeiras horas" que já passaram
    }
    if (it.intervalo_horas && it.ultimo_horimetro == null && horimetro !== null) {
      const b = baseDoItem(it, { horimetro, hoje: data, base: 'em_dia' });
      if (!b) sair = true; else corpo.ultimo_horimetro = b.ultimo_horimetro;
    }
    if (it.intervalo_km && it.ultimo_km == null && km !== null) {
      const b = baseDoItem({ ...it, intervalo_horas: null }, { km, hoje: data, base: 'em_dia' });
      if (!b) sair = true; else corpo.ultimo_km = b.ultimo_km;
    }
    if (it.intervalo_dias && !it.ultima_data) corpo.ultima_data = data;
    if (sair) { add({ ativo: false }, it.id); retirados++; continue; }
    if (Object.keys(corpo).length) { add(corpo, it.id); atualizados++; }
  }
  for (const [k, ids] of patches) {
    await sb(`/rest/v1/frota_plano_itens?id=in.(${ids.join(',')})`, { method: 'PATCH', body: { ...JSON.parse(k), atualizado_em: new Date().toISOString() } });
  }
  return { atualizados, retirados };
}

function registrarAgendamentos(r, autenticar, gestor, json) {
  // Agendar a manutenção para o dia em que o veículo volta da operação.
  r.post('/plano/agendar', autenticar, gestor, json, async (req, res) => {
    try {
      const c = req.body || {};
      const { placa, erro } = await placaDe(c.placa); // aceita a TAG no lugar da placa
      if (erro) throw erroUso(erro);
      if (!placa) throw erroUso('Escolha o veículo.');
      const data = dataIso(c.data);
      if (!data) throw erroUso('Informe a data do retorno.');
      const [ag] = await sb('/rest/v1/frota_agendamentos?select=id', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: { placa, data, obs: texto(c.obs, 300) || null, criado_por: req.usuario.email },
      });
      res.status(201).json({ id: ag.id });
    } catch (err) {
      if (/frota_agendamentos/.test(String(err?.message))) return res.status(503).json({ erro: 'Falta aplicar o SQL 010 no banco para agendar.' });
      falha(res, err, 'agendar');
    }
  });
  // Mudar a data, dar como feito ou cancelar.
  r.post('/plano/agendamentos/:id', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const c = req.body || {};
      const corpo = { atualizado_em: new Date().toISOString() };
      if (c.data !== undefined) { corpo.data = dataIso(c.data); if (!corpo.data) throw erroUso('Data inválida.'); }
      if (c.status !== undefined) { if (!['agendado', 'feito', 'cancelado'].includes(c.status)) throw erroUso('Situação inválida.'); corpo.status = c.status; }
      if (c.obs !== undefined) corpo.obs = texto(c.obs, 300) || null;
      const [ag] = (await sb(`/rest/v1/frota_agendamentos?id=eq.${id}&select=id`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: corpo })) || [];
      if (!ag) throw erroUso('Agendamento não encontrado.', 404);
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'atualizar o agendamento'); }
  });
}

function registrarModelosELeituras(r, autenticar, gestor, json) {
  registrarAgendamentos(r, autenticar, gestor, json);
  // Veículos com KM/horímetro atual, média por dia e quantos itens têm no plano.
  r.get('/plano/uso', autenticar, async (req, res) => {
    try {
      const hoje = hojeSantarem();
      const [{ veiculos, uso }, itens] = await Promise.all([
        carregarUso(hoje),
        sbTodos('/rest/v1/frota_plano_itens?select=placa&ativo=is.true'),
      ]);
      const qtd = {};
      for (const i of itens) qtd[i.placa] = (qtd[i.placa] || 0) + 1;
      const lista = (veiculos || [])
        .filter((v) => v.plate && String(v.status || '').toLowerCase() !== 'inativo')
        .map((v) => {
          const placa = placaLimpa(v.plate);
          return { placa, modelo: [v.brand, v.model].filter(Boolean).join(' '), tipo: v.type || '', setor: v.sector || '', itens: qtd[placa] || 0, uso: uso[placa] || null };
        })
        .sort((a, b) => (b.itens > 0) - (a.itens > 0) || a.placa.localeCompare(b.placa));
      res.json({ hoje, veiculos: lista, podeGerir: podeGerir(req.usuario.email) });
    } catch (err) { falha(res, err, 'carregar o uso dos veículos'); }
  });

  // Atualizar horímetro/KM (qualquer pessoa logada; fica registrado quem informou).
  r.post('/plano/leitura', autenticar, json, async (req, res) => {
    try {
      const c = req.body || {};
      const placa = placaLimpa(c.placa);
      if (!placa) throw erroUso('Informe a placa.');
      const data = dataIso(c.data) || hojeSantarem();
      if (data > hojeSantarem()) throw erroUso('A data não pode ser no futuro.');
      const km = numero(c.km); const h = numero(c.horimetro);
      if (Number.isNaN(km) || (km !== null && (km < 0 || km > 10_000_000))) throw erroUso('KM inválido.');
      if (Number.isNaN(h) || (h !== null && (h < 0 || h > 1_000_000))) throw erroUso('Horímetro inválido.');
      if (km === null && h === null) throw erroUso('Informe o horímetro ou o KM.');
      await sb('/rest/v1/frota_leituras', {
        method: 'POST',
        body: { placa, data, km: km === null ? null : Math.round(km), horimetro: h === null ? null : Math.round(h * 10) / 10, por: req.usuario.email },
      });
      const base = c.aplicar_base ? await aplicarBaseSemExecucao(placa, { horimetro: h, km, data }) : null;
      res.status(201).json({ ok: true, base });
    } catch (err) { falha(res, err, 'salvar a leitura'); }
  });

  // Média de uso por dia informada (vazio = volta a usar a calculada).
  r.post('/plano/media', autenticar, gestor, json, async (req, res) => {
    try {
      const c = req.body || {};
      const placa = placaLimpa(c.placa);
      if (!placa) throw erroUso('Informe a placa.');
      const hd = numero(c.horas_dia); const kd = numero(c.km_dia);
      if (Number.isNaN(hd) || (hd !== null && (hd <= 0 || hd > 24))) throw erroUso('Horas por dia: use um valor entre 0,1 e 24.');
      if (Number.isNaN(kd) || (kd !== null && (kd <= 0 || kd > 3000))) throw erroUso('KM por dia inválido.');
      if (hd === null && kd === null) {
        await sb(`/rest/v1/frota_veiculo_uso?placa=eq.${q(placa)}`, { method: 'DELETE' });
      } else {
        await sb('/rest/v1/frota_veiculo_uso?on_conflict=placa', {
          method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
          body: { placa, horas_dia: hd, km_dia: kd, atualizado_por: req.usuario.email, atualizado_em: new Date().toISOString() },
        });
      }
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'salvar a média'); }
  });

  r.get('/plano/modelos', autenticar, async (req, res) => {
    try {
      const [modelos, itens, aplicados] = await Promise.all([
        sb('/rest/v1/frota_plano_modelos?select=*&order=nome.asc'),
        sbTodos('/rest/v1/frota_plano_modelo_itens?select=*&order=modelo_id.asc,ordem.asc,id.asc'),
        sbTodos('/rest/v1/frota_plano_itens?select=placa,modelo_id&ativo=is.true&modelo_id=not.is.null'),
      ]);
      const placas = {};
      for (const a of aplicados) (placas[a.modelo_id] ||= new Set()).add(a.placa);
      res.json({
        modelos: (modelos || []).map((m) => ({ ...m, itens: itens.filter((i) => i.modelo_id === m.id), placas: [...(placas[m.id] || [])].sort() })),
        podeGerir: podeGerir(req.usuario.email),
      });
    } catch (err) {
      if (/frota_plano_modelos/.test(String(err?.message))) return res.status(503).json({ erro: 'Falta aplicar o SQL 008 no banco para usar os modelos.' });
      falha(res, err, 'carregar os modelos');
    }
  });

  // Criar ou editar um modelo com a lista de serviços.
  // Lê uma planilha de serviços para o modelo (não grava; a tela mostra para conferir).
  r.post('/plano/modelos/ler-planilha', autenticar, gestor, express.json({ limit: '12mb' }), async (req, res) => {
    try {
      const b64 = String(req.body?.base64 || '');
      if (!b64) throw erroUso('Escolha a planilha.');
      const bytes = Buffer.from(b64, 'base64');
      if (bytes.length > 8 * 1024 * 1024) throw erroUso('Planilha maior que 8 MB.');
      const medida = MEDIDAS.includes(req.body?.medida) ? req.body.medida : 'horas';
      res.json(await lerPlanilhaModelo(bytes, medida));
    } catch (err) { falha(res, err, 'ler a planilha'); }
  });

  // Planilha de exemplo para preencher.
  r.get('/plano/modelos/planilha-exemplo', autenticar, async (req, res) => {
    try {
      const medida = req.query.medida === 'km' ? 'km' : 'horas';
      const buf = await planilhaExemplo(medida);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="servicos-do-modelo-${medida}.xlsx"`);
      res.send(Buffer.from(buf));
    } catch (err) { falha(res, err, 'gerar a planilha de exemplo'); }
  });

  r.post('/plano/modelos', autenticar, gestor, json, async (req, res) => {
    try {
      const c = req.body || {};
      const { erros, dados, itens } = validarModelo(c);
      if (erros.length) return res.status(400).json({ erro: erros.slice(0, 5).join(' '), erros });
      const agora = new Date().toISOString();
      let id = Number(c.id) || null;
      if (id) {
        const [m] = (await sb(`/rest/v1/frota_plano_modelos?id=eq.${idValido(id)}&select=id`, {
          method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { ...dados, atualizado_em: agora },
        })) || [];
        if (!m) throw erroUso('Modelo não encontrado.', 404);
      } else {
        const [m] = await sb('/rest/v1/frota_plano_modelos?select=id', {
          method: 'POST', headers: { Prefer: 'return=representation' }, body: { ...dados, criado_por: req.usuario.email },
        });
        id = m.id;
      }
      const existentes = (await sb(`/rest/v1/frota_plano_modelo_itens?modelo_id=eq.${id}&select=id`)) || [];
      const manter = new Set(itens.filter((i) => i.id).map((i) => i.id));
      const sair = existentes.map((e) => e.id).filter((x) => !manter.has(x));
      if (sair.length) await sb(`/rest/v1/frota_plano_modelo_itens?id=in.(${sair.join(',')})`, { method: 'DELETE' });
      const ids = new Set(existentes.map((e) => e.id));
      for (const it of itens.filter((i) => i.id && ids.has(i.id))) {
        const { id: iid, ...resto } = it;
        await sb(`/rest/v1/frota_plano_modelo_itens?id=eq.${iid}&modelo_id=eq.${id}`, { method: 'PATCH', body: resto });
      }
      const novos = itens.filter((i) => !i.id || !ids.has(i.id)).map(({ id: _x, ...resto }) => ({ ...resto, modelo_id: id }));
      if (novos.length) await sb('/rest/v1/frota_plano_modelo_itens', { method: 'POST', body: novos });
      res.json({ ok: true, id });
    } catch (err) {
      if (/duplicate key|23505/.test(String(err?.message))) return res.status(400).json({ erro: 'Já existe um modelo com esse nome.' });
      falha(res, err, 'salvar o modelo');
    }
  });

  // Aplica o modelo a veículos: cria os itens preventivos que ainda não existem.
  r.post('/plano/modelos/:id/aplicar', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const c = req.body || {};
      const base = c.base === 'vazio' ? 'vazio' : 'em_dia';
      const hoje = hojeSantarem();
      const veics = (Array.isArray(c.veiculos) ? c.veiculos : []).map((v) => ({
        placa: placaLimpa(v.placa), horimetro: numero(v.horimetro), km: numero(v.km),
      })).filter((v) => v.placa);
      if (!veics.length) throw erroUso('Escolha pelo menos um veículo.');
      if (veics.length > 100) throw erroUso('No máximo 100 veículos por vez.');
      for (const v of veics) {
        if (Number.isNaN(v.horimetro) || Number.isNaN(v.km)) throw erroUso(`${v.placa}: horímetro ou KM inválido.`);
      }
      const [[modelo], mitens] = await Promise.all([
        sb(`/rest/v1/frota_plano_modelos?id=eq.${id}&select=*`),
        sb(`/rest/v1/frota_plano_modelo_itens?modelo_id=eq.${id}&tipo=eq.preventiva&select=*&order=ordem.asc`),
      ]);
      if (!modelo) throw erroUso('Modelo não encontrado.', 404);
      if (!mitens?.length) throw erroUso('O modelo não tem serviços preventivos.');
      const placasQ = veics.map((v) => q(v.placa)).join(',');
      const ja = await sbTodos(`/rest/v1/frota_plano_itens?placa=in.(${placasQ})&modelo_item_id=not.is.null&ativo=is.true&select=placa,modelo_item_id`);
      const existe = new Set(ja.map((x) => `${x.placa}|${x.modelo_item_id}`));
      const agora = new Date().toISOString();
      const linhas = []; const leituras = [];
      let pulados = 0;
      for (const v of veics) {
        if (v.horimetro !== null || v.km !== null) {
          leituras.push({ placa: v.placa, data: hoje, horimetro: v.horimetro, km: v.km === null ? null : Math.round(v.km), por: req.usuario.email });
        }
        for (const mi of mitens) {
          if (existe.has(`${v.placa}|${mi.id}`)) { pulados++; continue; }
          const b = baseDoItem(mi, { horimetro: v.horimetro, km: v.km, hoje, base });
          if (!b) { pulados++; continue; }
          linhas.push({
            placa: v.placa, servico: mi.servico,
            intervalo_km: mi.intervalo_km, intervalo_horas: mi.intervalo_horas, intervalo_dias: mi.intervalo_dias,
            aviso_km: avisoPadrao(mi.intervalo_km, 100, 1000),
            aviso_horas: AVISO_HORAS_PADRAO, // 50 h antes: tempo para cotar e comprar
            aviso_dias: avisoPadrao(mi.intervalo_dias, 7, 15),
            ...b, unico: !!mi.unico, modelo_id: id, modelo_item_id: mi.id,
            obs: mi.grupo || null, criado_por: req.usuario.email, atualizado_em: agora,
          });
        }
      }
      if (leituras.length) await sb('/rest/v1/frota_leituras', { method: 'POST', body: leituras });
      for (let k = 0; k < linhas.length; k += 500) await sb('/rest/v1/frota_plano_itens', { method: 'POST', body: linhas.slice(k, k + 500) });
      res.json({ criados: linhas.length, pulados });
    } catch (err) { falha(res, err, 'aplicar o modelo'); }
  });

  // Revisão inteira feita sem OS: registra vários serviços de uma vez.
  r.post('/plano/executado-lote', autenticar, gestor, json, async (req, res) => {
    try {
      const ids = listaIds(req.body?.ids);
      const data = dataIso(req.body?.data);
      if (!data) throw erroUso('Informe a data da execução.');
      if (data > hojeSantarem()) throw erroUso('A data não pode ser no futuro.');
      const km = numero(req.body?.km); const h = numero(req.body?.horimetro);
      if (Number.isNaN(km) || (km !== null && (km < 0 || km > 10_000_000))) throw erroUso('KM inválido.');
      if (Number.isNaN(h) || (h !== null && (h < 0 || h > 1_000_000))) throw erroUso('Horímetro inválido.');
      const feitos = (await sb(`/rest/v1/frota_plano_itens?id=in.(${ids.join(',')})&select=id`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' },
        body: { ultima_data: data, ultimo_km: km === null ? null : Math.round(km), ultimo_horimetro: h, atualizado_em: new Date().toISOString() },
      })) || [];
      await desativarUnicos(ids);
      res.json({ ok: true, feitos: feitos.length });
    } catch (err) { falha(res, err, 'registrar a revisão'); }
  });

  // Uma OS preventiva para vários serviços do mesmo veículo (a revisão).
  r.post('/plano/gerar-os-lote', autenticar, gestor, json, async (req, res) => {
    try {
      const ids = listaIds(req.body?.ids, 200);
      const itens = (await sb(`/rest/v1/frota_plano_itens?id=in.(${ids.join(',')})&select=*`)) || [];
      if (!itens.length) throw erroUso('Serviços não encontrados.', 404);
      const placas = [...new Set(itens.map((i) => i.placa))];
      if (placas.length > 1) throw erroUso('Escolha serviços de um veículo só.');
      const livres = itens.filter((i) => !i.os_aberta_id);
      if (!livres.length) throw erroUso('Esses serviços já estão numa OS aberta.');
      const placa = placas[0];
      const { uso } = await carregarUso();
      const atual = uso[placa] || {};
      const [veic] = (await sb(`/rest/v1/vehicles?plate=eq.${q(placa)}&select=sector&limit=1`)) || [];
      const lista = livres.map((i) => i.servico).join('; ');
      const [os] = await sb('/rest/v1/frota_os?select=id,numero', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: {
          placa, tipo: 'preventiva',
          descricao: texto(`Revisão do plano de manutenção (${livres.length} serviço(s)): ${lista}`, 2000),
          data_entrada: hojeSantarem(), km: atual.km ?? null, horimetro: atual.horimetro ?? null,
          centro_custo: veic?.sector || null, criado_por: req.usuario.email, plano_item_id: livres[0].id,
        },
      });
      await Promise.all([
        sb(`/rest/v1/frota_plano_itens?id=in.(${livres.map((i) => i.id).join(',')})`, { method: 'PATCH', body: { os_aberta_id: os.id } }),
        sb('/rest/v1/frota_os_historico', { method: 'POST', body: { os_id: os.id, por: req.usuario.email, acao: 'Abriu a OS pelo plano de manutenção', detalhe: `${livres.length} serviço(s)` } }),
        gravarChecklistOs(os.id, livres),
        Number(req.body?.agendamento_id) > 0
          ? sb(`/rest/v1/frota_agendamentos?id=eq.${Number(req.body.agendamento_id)}&placa=eq.${q(placa)}`, { method: 'PATCH', body: { os_id: os.id } }).catch(() => null)
          : null,
      ]);
      res.status(201).json({ os });
    } catch (err) { falha(res, err, 'gerar a OS da revisão'); }
  });
}
