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
import crypto from 'node:crypto';
import {
  sb, sbTodos, q, texto, dataIso, numero, hojeSantarem, placaLimpa, permitido,
  enviarEmail, escHtml, dataBr,
} from './frotaComum.js';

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

const podeGerir = (email) => permitido('FROTA_GESTORES', email);
const DIA_MS = 86400000;

function erroUso(msg, status = 400) { return Object.assign(new Error(msg), { status, uso: true }); }
function falha(res, err, contexto) {
  if (err?.uso) return res.status(err.status).json({ erro: err.message });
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

/**
 * KM e horímetro atuais por placa (último abastecimento) e média por dia nos
 * últimos 60 dias. Fallback do KM: cadastro do veículo (vehicles.km).
 */
export function calcularUso(requests, veiculos, hoje = hojeSantarem()) {
  const uso = {};
  const inicio = somarDias(hoje, -60);
  for (const v of veiculos || []) {
    const p = placaLimpa(v.plate);
    if (p) uso[p] = { km: Number.isFinite(Number(v.km)) && v.km !== null ? Number(v.km) : null, kmData: null, horimetro: null, kmDia: null, horasDia: null, _km: [], _h: [] };
  }
  for (const r of requests || []) {
    const p = placaLimpa(r.plate);
    if (!p) continue;
    const dia = String(r.created_at || r.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) continue;
    uso[p] ||= { km: null, kmData: null, horimetro: null, kmDia: null, horasDia: null, _km: [], _h: [] };
    const km = Number(r.km);
    if (Number.isFinite(km) && km > 0 && km < 5_000_000) uso[p]._km.push([dia, km]);
    const h = numero(r.horimetre);
    if (h !== null && !Number.isNaN(h) && h > 0) uso[p]._h.push([dia, h]);
  }
  const ritmo = (pts) => {
    const rec = pts.filter(([d]) => d >= inicio).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (rec.length < 2) return null;
    const [d0, v0] = rec[0]; const [d1, v1] = rec[rec.length - 1];
    const dias = diasEntre(d0, d1);
    return dias >= 7 && v1 > v0 ? (v1 - v0) / dias : null;
  };
  for (const u of Object.values(uso)) {
    if (u._km.length) {
      // o maior KM informado (evita digitação errada para baixo); data do último
      const ult = u._km.reduce((a, b) => (b[0] >= a[0] ? b : a));
      u.km = Math.max(...u._km.map((x) => x[1]));
      u.kmData = ult[0];
    }
    if (u._h.length) u.horimetro = Math.max(...u._h.map((x) => x[1]));
    u.kmDia = ritmo(u._km);
    u.horasDia = ritmo(u._h);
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
      const falta = prox - u.km;
      const previsto = u.kmDia ? somarDias(hoje, Math.max(falta, 0) / u.kmDia) : null;
      gat.push({ tipo: 'km', proximo: prox, falta, aviso: item.aviso_km ?? 1000, previsto, texto: `${prox.toLocaleString('pt-BR')} km` });
    } else gat.push({ tipo: 'km', semBase: true, falta: item.ultimo_km == null ? 'ultima' : 'atual' });
  }
  if (item.intervalo_horas) {
    if (item.ultimo_horimetro !== null && item.ultimo_horimetro !== undefined && u.horimetro !== null && u.horimetro !== undefined) {
      const prox = Number(item.ultimo_horimetro) + Number(item.intervalo_horas);
      const falta = Math.round((prox - u.horimetro) * 10) / 10;
      const previsto = u.horasDia ? somarDias(hoje, Math.max(falta, 0) / u.horasDia) : null;
      gat.push({ tipo: 'horas', proximo: prox, falta, aviso: Number(item.aviso_horas ?? 50), previsto, texto: `${prox.toLocaleString('pt-BR')} h` });
    } else gat.push({ tipo: 'horas', semBase: true, falta: item.ultimo_horimetro == null ? 'ultima' : 'atual' });
  }
  const calc = gat.filter((g) => !g.semBase);
  let situacao = 'em_dia';
  if (!calc.length) situacao = 'sem_base';
  else if (calc.some((g) => g.falta <= 0)) situacao = 'vencido';
  else if (calc.some((g) => g.falta <= g.aviso)) situacao = 'proximo';
  const datas = calc.map((g) => g.previsto).filter(Boolean).sort();
  return { situacao, gatilhos: gat, previsto: datas[0] || null };
}

export async function carregarPlano({ placa = '', incluirInativos = false } = {}) {
  const hoje = hojeSantarem();
  const filtros = [];
  if (placa) filtros.push(`placa=eq.${q(placa)}`);
  if (!incluirInativos) filtros.push('ativo=is.true');
  const [itens, veiculos, requests] = await Promise.all([
    sbTodos(`/rest/v1/frota_plano_itens?select=*${filtros.length ? '&' + filtros.join('&') : ''}&order=placa.asc,id.asc`),
    sb('/rest/v1/vehicles?select=plate,model,brand,sector,km,status&limit=2000'),
    sbTodos(`/rest/v1/requests?select=plate,km,horimetre,created_at,date&created_at=gte.${somarDias(hoje, -400)}&order=created_at.asc,id.asc`),
  ]);
  const uso = calcularUso(requests, veiculos, hoje);
  const info = Object.fromEntries((veiculos || []).map((v) => [placaLimpa(v.plate), { modelo: [v.brand, v.model].filter(Boolean).join(' '), setor: v.sector || '' }]));
  return {
    hoje,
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
  if (!dados.intervalo_km && !dados.intervalo_horas && !dados.intervalo_dias)
    erros.push('Informe pelo menos um intervalo (KM, horas ou dias).');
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
  const tabela = (lista, cor) => `<table cellpadding="6" style="border-collapse:collapse;width:100%">
    <tr style="background:#f4f4f6"><th align="left">Placa</th><th align="left">Serviço</th><th align="left">Situação</th><th align="left">OS</th></tr>
    ${lista.map((i) => `<tr><td style="border-bottom:1px solid #eee"><b>${escHtml(i.placa)}</b><br><span style="color:#667;font-size:12px">${escHtml(i.veiculo?.modelo || '')}</span></td>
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
  const gestor = (req, res, next) =>
    podeGerir(req.usuario.email) ? next() : res.status(403).json({ erro: 'Só o setor de frota pode mexer no plano.' });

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
      res.json({ ...dados, servicos: SERVICOS_SUGERIDOS, podeGerir: podeGerir(req.usuario.email) });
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
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'registrar a execução'); }
  });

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
      ]);
      res.status(201).json({ os });
    } catch (err) { falha(res, err, 'gerar a OS'); }
  });
}
