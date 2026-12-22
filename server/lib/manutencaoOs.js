// Ordens de serviço (OS) de manutenção, em etapas:
//   cotacao   → OS aberta (inserção feita); recebe cotações e espera aprovação
//   pagamento → cotação aprovada; falta o pedido de pagamento
//   execucao  → pagamento pedido ao financeiro; serviço em andamento
//   concluida → veículo liberado; entra no histórico/BI
//   cancelada
//
// Banco: frota_os, frota_os_cotacoes, frota_os_historico no Supabase Abast
// (database/004_frota_os.sql). Anexos no bucket privado frota-notas, pasta os/.
//
// Quem faz cada etapa vem do Portal Rezende (acessos.js): solicitante, cotacao,
// aprovacao e pagamento. Com o controle desligado no portal, valem as variáveis
// opcionais (Render):
//   FROTA_GESTORES          — quem abre e movimenta OS. Vazio = qualquer pessoa logada.
//   FROTA_APROVADORES       — quem aprova a cotação. Vazio = qualquer gestor.
//   FROTA_LIMITE_APROVACAO  — valor (R$) acima do qual só a Presidência aprova.
//   FROTA_APROVADORES_PRESIDENCIA — e-mail(s) da Presidência (aprova qualquer valor).
//   FROTA_EMAIL_FINANCEIRO  — quem recebe o pedido de pagamento (o grupo do financeiro).
//   (o pedido de aprovação vai para FROTA_APROVADORES; e-mail precisa de FROTA_EMAIL_REMETENTE)

import express from 'express';
import crypto from 'node:crypto';
import {
  sb, q, texto, dataIso, numero, hojeSantarem, placaLimpa, listaEmails, permitido,
  lerArquivoBase64, subirArquivo, enviarArquivo, enviarEmail, htmlEmail, moedaBr, dataBr,
} from './frotaComum.js';
import { identificar, placaDe } from './veiculoId.js';
import { FORMAS_PAGAMENTO } from './comprasRua.js';
import { acessoCompleto, aprovador, ehSolicitante, exigir, modoAcessos, pessoasComCargo, recusar, temCargo } from './acessos.js';

export const TIPOS_OS = ['corretiva', 'preventiva', 'preditiva'];
export const STATUS_OS = ['cotacao', 'pagamento', 'execucao', 'concluida', 'cancelada'];

const podeGerir = ehSolicitante;
const podeCotar = (email) => temCargo('cotacao', 'FROTA_GESTORES', email);
export const podePagar = (email) => temCargo('pagamento', 'FROTA_GESTORES', email);

// Alçada. No portal, cada aprovador tem o próprio limite (vazio = qualquer valor).
// Nas variáveis antigas: até FROTA_LIMITE_APROVACAO (R$) aprova quem está em
// FROTA_APROVADORES (vazio = qualquer gestor); acima do limite só a Presidência
// (FROTA_APROVADORES_PRESIDENCIA). Sem limite configurado, não há alçada.

/** Valor acima do qual só aprova quem não tem limite (null = não há alçada). */
export function limiteAprovacao() {
  if (modoAcessos() === 'portal') {
    const limites = pessoasComCargo('aprovacao').map((p) => p.limite).filter((l) => l !== null);
    return limites.length ? Math.max(...limites) : null;
  }
  const n = numero(process.env.FROTA_LIMITE_APROVACAO);
  return n === null || Number.isNaN(n) || n <= 0 ? null : n;
}
function ehPresidencia(email) {
  return listaEmails(process.env.FROTA_APROVADORES_PRESIDENCIA).includes(String(email || '').toLowerCase());
}
/** { limite } de quem aprova (limite null = qualquer valor) ou null para quem não aprova. */
function alcadaDe(email) {
  if (modoAcessos() !== 'variaveis') return aprovador(email);
  if (ehPresidencia(email)) return { limite: null };
  const comum = listaEmails(process.env.FROTA_APROVADORES).length ? permitido('FROTA_APROVADORES', email) : podeGerir(email);
  return comum ? { limite: limiteAprovacao() } : null;
}
/** Pode aprovar uma cotação deste valor? (sem valor: pode aprovar alguma?) */
export function podeAprovar(email, valor = null) {
  const alcada = alcadaDe(email);
  return !!alcada && (valor === null || alcada.limite === null || valor <= alcada.limite);
}
/** Quem deve receber o pedido de aprovação para este valor. */
function aprovadoresPara(valor) {
  if (modoAcessos() === 'portal')
    return pessoasComCargo('aprovacao').filter((p) => p.limite === null || valor <= p.limite).map((p) => p.email);
  const lim = limiteAprovacao();
  if (lim !== null && valor > lim) return listaEmails(process.env.FROTA_APROVADORES_PRESIDENCIA);
  return listaEmails(process.env.FROTA_APROVADORES);
}
/** Quem recebe o aviso de pagamento: o grupo do financeiro ou, sem ele, quem tem o cargo no portal. */
function financeiro() {
  const grupo = listaEmails(process.env.FROTA_EMAIL_FINANCEIRO);
  return grupo.length ? grupo : pessoasComCargo('pagamento').map((p) => p.email);
}

/** Telas de fila que aparecem no menu da pessoa (super admin do portal vê todas). */
export function telasDe(email) {
  const completo = acessoCompleto(email);
  return { aprovacoes: completo || podeAprovar(email), pagamentos: completo || podePagar(email) };
}

function erroUso(msg, status = 400) {
  return Object.assign(new Error(msg), { status, uso: true });
}
function falha(res, err, contexto) {
  if (err?.uso) return res.status(err.status).json({ erro: err.message });
  console.error(`[os] ${contexto}:`, err?.message || err);
  res.status(err?.status || 502).json({ erro: err?.status === 503 ? err.message : `Falha ao ${contexto}. Tente de novo.` });
}
function idValido(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw erroUso('OS inválida.');
  return n;
}
function km(v, rotulo = 'KM') {
  const n = numero(v);
  if (n === null) return null;
  if (Number.isNaN(n) || n < 0 || n > 10_000_000) throw erroUso(`${rotulo} inválido.`);
  return Math.round(n);
}

async function carregarOs(id) {
  const [os] = (await sb(`/rest/v1/frota_os?id=eq.${id}&select=*`)) || [];
  if (!os) throw erroUso('OS não encontrada.', 404);
  return os;
}
async function historico(osId, por, acao, detalhe = null) {
  await sb('/rest/v1/frota_os_historico', { method: 'POST', body: { os_id: osId, por, acao, detalhe } });
}
async function atualizar(id, statusEsperado, dados) {
  const filtro = statusEsperado ? `&status=in.(${[].concat(statusEsperado).join(',')})` : '';
  const [os] = (await sb(`/rest/v1/frota_os?id=eq.${id}${filtro}&select=*`, {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: { ...dados, atualizado_em: new Date().toISOString() },
  })) || [];
  if (!os) throw erroUso('Esta OS mudou de etapa enquanto você editava. Recarregue a tela.', 409);
  return os;
}

/** Valida a etapa 1 (inserção). */
export function validarInsercao(c, hoje = hojeSantarem()) {
  const erros = [];
  const placa = placaLimpa(c.placa);
  if (!placa) erros.push('Escolha o veículo (TAG ou placa).');
  const tipo = texto(c.tipo, 20).toLowerCase();
  if (!TIPOS_OS.includes(tipo)) erros.push('Escolha o tipo (corretiva, preventiva ou preditiva).');
  const descricao = texto(c.descricao, 2000);
  if (descricao.length < 3) erros.push('Descreva o problema ou o serviço.');
  const data = dataIso(c.data_entrada) || hoje;
  if (data > hoje) erros.push('A data de entrada não pode ser no futuro.');
  let kmV = null; let hor = null;
  try { kmV = km(c.km); } catch (e) { erros.push(e.message); }
  const h = numero(c.horimetro);
  if (Number.isNaN(h) || (h !== null && (h < 0 || h > 1_000_000))) erros.push('Horímetro inválido.');
  else hor = h;
  return {
    erros,
    dados: {
      placa, tipo, descricao, data_entrada: data, km: kmV, horimetro: hor,
      centro_custo: texto(c.centro_custo, 80) || null,
      oficina: texto(c.oficina, 150) || null,
    },
  };
}

async function avisar(tipo, os, base, extra = {}) {
  const link = `${base}/frota?aba=manutencao&sub=os&os=${os.id}`;
  const veic = await identificar(os.placa);
  const linhas = [
    ['OS', os.numero], ...veic.linhas, ['Tipo', os.tipo], ['Centro de custo', os.centro_custo || '—'],
    ['Descrição', os.descricao],
  ];
  if (tipo === 'aprovacao') {
    for (const c of extra.cotacoes || []) linhas.push([`Cotação: ${c.fornecedor}`, `${moedaBr(c.valor)}${c.prazo_dias ? ` · ${c.prazo_dias} dia(s)` : ''}`]);
    const menor = Math.min(...(extra.cotacoes || []).map((c) => Number(c.valor) || 0));
    const lim = limiteAprovacao();
    if (lim !== null && menor > lim) linhas.push(['Alçada', `Acima de ${moedaBr(lim)}: aprovação da Presidência`]);
    return enviarEmail({
      para: aprovadoresPara(menor),
      tipo: 'os_aprovacao',
      assunto: `Aprovar cotação: ${os.numero} · ${veic.curto}`,
      html: htmlEmail(`Cotação para aprovar — ${os.numero}`, linhas, link, 'Abrir a OS para aprovar'),
    });
  }
  if (tipo === 'pagamento') {
    linhas.push(['Fornecedor', os.fornecedor], ['Valor', moedaBr(os.valor_aprovado)]);
    // No portal o aviso sai na aprovação, antes de o financeiro preencher estes dados.
    if (os.forma_pagamento) linhas.push(['Forma de pagamento', os.forma_pagamento], ['Vencimento', dataBr(os.vencimento) || '—'], ['Nota fiscal', os.numero_nf || '—']);
    linhas.push(['Aprovado por', os.aprovado_por || '—']);
    return enviarEmail({
      para: financeiro(),
      tipo: 'os_pagamento',
      assunto: `Pedido de pagamento: ${os.numero} · ${os.fornecedor} · ${moedaBr(os.valor_aprovado)}`,
      html: htmlEmail(`Pedido de pagamento — ${os.numero}`, linhas, link, 'Abrir a OS'),
    });
  }
  return false;
}
function avisarSemTravar(tipo, os, req, extra) {
  const base = `${req.protocol}://${req.get('host')}`;
  avisar(tipo, os, base, extra).catch((e) => console.warn(`[os] aviso "${tipo}" não enviado:`, e?.message || e));
}

/**
 * Registra as rotas /api/frota/os* no router da Central da Frota.
 * Chame ANTES do r.use(express.json()) geral (anexos em base64).
 */
export function registrarOs(r, autenticar) {
  const json = express.json({ limit: '15mb' });
  const gestor = exigir(podeGerir, 'Só o setor de frota pode movimentar OS.');
  const comprador = exigir(podeCotar, 'Só quem tem o cargo de Cotação pode mexer nas cotações.');
  const pagador = exigir(podePagar, 'Só quem tem o cargo de Pagamento pode registrar o pagamento.');

  // Listas para os formulários.
  r.get('/os/opcoes', autenticar, async (req, res) => {
    try {
      const [veiculos, fornOs, fornManut, fornRua] = await Promise.all([
        sb('/rest/v1/vehicles?select=plate,model,brand,sector,km,status&order=plate.asc&limit=2000'),
        sb('/rest/v1/frota_os_cotacoes?select=fornecedor&limit=5000').catch(() => []),
        sb('/rest/v1/frota_manut_registros?select=fornecedor&fornecedor=not.is.null&limit=5000').catch(() => []),
        sb('/rest/v1/frota_compras_rua?select=fornecedor&limit=5000').catch(() => []),
      ]);
      const ativos = (veiculos || []).filter((v) => v.plate && String(v.status || '').toLowerCase() !== 'inativo');
      const fornecedores = [...new Set([...(fornOs || []), ...(fornManut || []), ...(fornRua || [])]
        .map((x) => texto(x.fornecedor, 150)).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
      res.json({
        veiculos: ativos.map((v) => ({ placa: v.plate, modelo: [v.brand, v.model].filter(Boolean).join(' '), setor: v.sector || '', km: v.km ?? null })),
        centrosCusto: [...new Set(ativos.map((v) => texto(v.sector, 80)).filter(Boolean))].sort(),
        fornecedores,
        tipos: TIPOS_OS,
        formasPagamento: FORMAS_PAGAMENTO,
        podeGerir: podeGerir(req.usuario.email),
        podeCotar: podeCotar(req.usuario.email),
        podePagar: podePagar(req.usuario.email),
        podeAprovar: podeAprovar(req.usuario.email),
        meuLimite: alcadaDe(req.usuario.email)?.limite ?? null, // null = qualquer valor (se podeAprovar)
        porCargo: modoAcessos() === 'portal',
        limiteAprovacao: limiteAprovacao(),
        hoje: hojeSantarem(),
      });
    } catch (err) { falha(res, err, 'carregar as opções'); }
  });

  // Último KM e horímetro informados no abastecimento (para sugerir na abertura).
  r.get('/os/ultimo-km', autenticar, async (req, res) => {
    try {
      const placa = placaLimpa(req.query.placa);
      if (!placa) return res.json({});
      const [ult] = (await sb(`/rest/v1/requests?plate=eq.${q(placa)}&km=not.is.null&select=km,horimetre,date,created_at&order=created_at.desc&limit=1`)) || [];
      if (!ult) return res.json({});
      const hor = numero(ult.horimetre);
      res.json({ km: ult.km ?? null, horimetro: Number.isNaN(hor) ? null : hor, data: String(ult.created_at || ult.date || '').slice(0, 10) });
    } catch (err) { falha(res, err, 'buscar o último KM'); }
  });

  // Lista de OS.
  r.get('/os', autenticar, async (req, res) => {
    try {
      const f = [];
      const st = String(req.query.status || '');
      if (st === 'abertas') f.push('status=in.(cotacao,pagamento,execucao)');
      else if (STATUS_OS.includes(st)) f.push(`status=eq.${st}`);
      const placa = placaLimpa(req.query.placa);
      if (placa) f.push(`placa=eq.${q(placa)}`);
      const de = dataIso(req.query.de); const ate = dataIso(req.query.ate);
      if (de) f.push(`data_entrada=gte.${de}`);
      if (ate) f.push(`data_entrada=lte.${ate}`);
      const rows = await sb(`/rest/v1/frota_os?select=id,numero,placa,centro_custo,tipo,descricao,oficina,data_entrada,status,fornecedor,valor_aprovado,vencimento,data_conclusao,criado_por,atualizado_em&${f.join('&')}${f.length ? '&' : ''}order=data_entrada.desc,id.desc&limit=1000`);
      res.json({ ordens: rows || [] });
    } catch (err) { falha(res, err, 'carregar as OS'); }
  });

  // Uma OS com cotações e linha do tempo.
  r.get('/os/:id', autenticar, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const [os, cotacoes, hist] = await Promise.all([
        carregarOs(id),
        sb(`/rest/v1/frota_os_cotacoes?os_id=eq.${id}&select=id,fornecedor,valor,prazo_dias,obs,anexo_tipo,criado_por,criado_em&order=valor.asc,id.asc`),
        sb(`/rest/v1/frota_os_historico?os_id=eq.${id}&select=em,por,acao,detalhe&order=em.asc,id.asc`),
      ]);
      const [compras, checklist] = await Promise.all([
        sb(`/rest/v1/frota_compras_rua?os_id=eq.${id}&select=id,data_compra,descricao,fornecedor,valor,status`).catch(() => []),
        sb(`/rest/v1/frota_os_checklist?os_id=eq.${id}&select=*&order=ordem.asc,id.asc`).catch(() => null), // null = falta o SQL 009
      ]);
      delete os.nf_path;
      res.json({ os, cotacoes: cotacoes || [], historico: hist || [], compras: compras || [], checklist });
    } catch (err) { falha(res, err, 'abrir a OS'); }
  });

  // Etapa 1: abrir OS.
  r.post('/os', autenticar, gestor, json, async (req, res) => {
    try {
      const { erros, dados } = validarInsercao(req.body || {});
      const veic = await placaDe(req.body?.placa); // aceita a TAG no lugar da placa
      if (veic.erro) erros.push(veic.erro); else dados.placa = veic.placa;
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });
      const [os] = await sb('/rest/v1/frota_os?select=*', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: { ...dados, criado_por: req.usuario.email },
      });
      await historico(os.id, req.usuario.email, 'Abriu a OS', `${os.tipo} · ${os.descricao.slice(0, 120)}`);
      console.log(`[os] ${os.numero} aberta por ${req.usuario.email}`);
      res.status(201).json({ os });
    } catch (err) { falha(res, err, 'abrir a OS'); }
  });

  // Corrigir dados da inserção (enquanto não concluída).
  r.post('/os/:id/editar', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const { erros, dados } = validarInsercao(req.body || {});
      const veic = await placaDe(req.body?.placa); // aceita a TAG no lugar da placa
      if (veic.erro) erros.push(veic.erro); else dados.placa = veic.placa;
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });
      const os = await atualizar(id, ['cotacao', 'pagamento', 'execucao'], dados);
      await historico(id, req.usuario.email, 'Corrigiu os dados da OS');
      res.json({ os });
    } catch (err) { falha(res, err, 'salvar a OS'); }
  });

  // Etapa 2: incluir cotação (com orçamento anexado, opcional).
  r.post('/os/:id/cotacoes', autenticar, comprador, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const os = await carregarOs(id);
      if (os.status !== 'cotacao') throw erroUso('Só dá para incluir cotação antes da aprovação.');
      const c = req.body || {};
      const fornecedor = texto(c.fornecedor, 150);
      const valor = numero(c.valor);
      const prazo = numero(c.prazo_dias);
      const erros = [];
      if (!fornecedor) erros.push('Informe o fornecedor.');
      if (valor === null || Number.isNaN(valor) || valor <= 0) erros.push('Informe o valor da cotação.');
      if (Number.isNaN(prazo) || (prazo !== null && (prazo < 0 || prazo > 365))) erros.push('Prazo inválido.');
      let anexo = null;
      if (c.arquivoBase64) {
        anexo = lerArquivoBase64(c.arquivoBase64, c.arquivoTipo);
        if (anexo.erro) erros.push(anexo.erro);
      }
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });
      let anexo_path = null;
      if (anexo) {
        anexo_path = `os/${os.numero}/cotacao_${crypto.randomBytes(6).toString('hex')}.${anexo.ext}`;
        await subirArquivo(anexo_path, anexo.bytes, anexo.tipo);
      }
      const [cot] = await sb('/rest/v1/frota_os_cotacoes?select=id,fornecedor,valor,prazo_dias,obs,anexo_tipo,criado_por,criado_em', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: {
          os_id: id, fornecedor, valor: Math.round(valor * 100) / 100, prazo_dias: prazo === null ? null : Math.round(prazo),
          obs: texto(c.obs, 500) || null, anexo_path, anexo_tipo: anexo?.tipo || null, criado_por: req.usuario.email,
        },
      });
      await historico(id, req.usuario.email, 'Incluiu cotação', `${fornecedor} · ${moedaBr(cot.valor)}`);
      res.status(201).json({ cotacao: cot });
    } catch (err) { falha(res, err, 'incluir a cotação'); }
  });

  r.post('/os/:id/cotacoes/:cid/remover', autenticar, comprador, async (req, res) => {
    try {
      const id = idValido(req.params.id); const cid = idValido(req.params.cid);
      const os = await carregarOs(id);
      if (os.status !== 'cotacao') throw erroUso('A cotação já foi aprovada; não dá para remover.');
      const rem = await sb(`/rest/v1/frota_os_cotacoes?id=eq.${cid}&os_id=eq.${id}&select=fornecedor,valor`, {
        method: 'DELETE', headers: { Prefer: 'return=representation' },
      });
      if (!rem?.length) throw erroUso('Cotação não encontrada.', 404);
      await historico(id, req.usuario.email, 'Removeu cotação', `${rem[0].fornecedor} · ${moedaBr(rem[0].valor)}`);
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'remover a cotação'); }
  });

  r.get('/os/:id/cotacoes/:cid/anexo', autenticar, async (req, res) => {
    try {
      const id = idValido(req.params.id); const cid = idValido(req.params.cid);
      const [c] = (await sb(`/rest/v1/frota_os_cotacoes?id=eq.${cid}&os_id=eq.${id}&select=anexo_path,anexo_tipo`)) || [];
      if (!c?.anexo_path) return res.status(404).json({ erro: 'Esta cotação não tem anexo.' });
      await enviarArquivo(res, c.anexo_path, c.anexo_tipo, `orcamento-${cid}`);
    } catch (err) { falha(res, err, 'abrir o orçamento'); }
  });

  // Pede aprovação por e-mail a quem pode aprovar o valor.
  r.post('/os/:id/pedir-aprovacao', autenticar, comprador, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const os = await carregarOs(id);
      if (os.status !== 'cotacao') throw erroUso('Esta OS não está esperando aprovação.');
      const cotacoes = (await sb(`/rest/v1/frota_os_cotacoes?os_id=eq.${id}&select=fornecedor,valor,prazo_dias&order=valor.asc`)) || [];
      if (!cotacoes.length) throw erroUso('Inclua pelo menos uma cotação antes de pedir aprovação.');
      const base = `${req.protocol}://${req.get('host')}`;
      let enviado = false;
      try { enviado = await avisar('aprovacao', os, base, { cotacoes }); }
      catch (e) { console.warn('[os] pedido de aprovação não enviado:', e?.message || e); }
      await historico(id, req.usuario.email, 'Pediu aprovação', enviado ? 'e-mail enviado aos aprovadores' : 'e-mail não configurado');
      res.json({ enviado });
    } catch (err) { falha(res, err, 'pedir aprovação'); }
  });

  // Etapa 2 → 3: aprovar uma cotação.
  r.post('/os/:id/aprovar', autenticar, json, async (req, res) => {
    try {
      if (!podeAprovar(req.usuario.email)) return recusar(res, 'Você não está na lista de quem aprova cotações.');
      const id = idValido(req.params.id); const cid = idValido(req.body?.cotacao_id);
      const [c] = (await sb(`/rest/v1/frota_os_cotacoes?id=eq.${cid}&os_id=eq.${id}&select=id,fornecedor,valor`)) || [];
      if (!c) throw erroUso('Cotação não encontrada.', 404);
      if (!podeAprovar(req.usuario.email, Number(c.valor)))
        throw erroUso(`Você aprova até ${moedaBr(alcadaDe(req.usuario.email).limite)}. Acima disso, peça a quem tem alçada maior, como a Presidência.`, 403);
      const os = await atualizar(id, 'cotacao', {
        status: 'pagamento', cotacao_aprovada_id: c.id, fornecedor: c.fornecedor, valor_aprovado: c.valor,
        aprovado_por: req.usuario.email, aprovado_em: new Date().toISOString(),
      });
      await historico(id, req.usuario.email, 'Aprovou a cotação', `${c.fornecedor} · ${moedaBr(c.valor)}${texto(req.body?.obs, 300) ? ` · ${texto(req.body.obs, 300)}` : ''}`);
      // Por cargo, é o financeiro que registra o pagamento: avisa que a OS chegou para ele.
      if (modoAcessos() === 'portal') avisarSemTravar('pagamento', os, req);
      res.json({ os });
    } catch (err) { falha(res, err, 'aprovar a cotação'); }
  });

  // Etapa 3: pedido de pagamento (vai por e-mail ao financeiro).
  r.post('/os/:id/pagamento', autenticar, pagador, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const atual = await carregarOs(id);
      if (atual.status !== 'pagamento') throw erroUso('Esta OS não está na etapa de pagamento.');
      const c = req.body || {};
      const erros = [];
      const forma = texto(c.forma_pagamento, 60);
      if (!FORMAS_PAGAMENTO.includes(forma)) erros.push('Escolha a forma de pagamento.');
      const venc = c.vencimento ? dataIso(c.vencimento) : null;
      if (c.vencimento && !venc) erros.push('Vencimento inválido.');
      let nf = null;
      if (c.arquivoBase64) { nf = lerArquivoBase64(c.arquivoBase64, c.arquivoTipo); if (nf.erro) erros.push(nf.erro); }
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });
      let nf_path = null;
      if (nf) {
        nf_path = `os/${atual.numero}/nf_${crypto.randomBytes(6).toString('hex')}.${nf.ext}`;
        await subirArquivo(nf_path, nf.bytes, nf.tipo);
      }
      const os = await atualizar(id, 'pagamento', {
        status: 'execucao', forma_pagamento: forma, vencimento: venc, numero_nf: texto(c.numero_nf, 60) || null,
        ...(nf_path ? { nf_path, nf_tipo: nf.tipo } : {}),
        pagamento_por: req.usuario.email, pagamento_em: new Date().toISOString(),
      });
      await historico(id, req.usuario.email, modoAcessos() === 'portal' ? 'Registrou o pagamento' : 'Pediu o pagamento', `${forma}${venc ? ` · vence ${dataBr(venc)}` : ''}`);
      if (modoAcessos() !== 'portal') avisarSemTravar('pagamento', os, req); // por cargo, o aviso já saiu na aprovação
      delete os.nf_path;
      res.json({ os });
    } catch (err) { falha(res, err, 'pedir o pagamento'); }
  });

  r.get('/os/:id/nf', autenticar, async (req, res) => {
    try {
      const os = await carregarOs(idValido(req.params.id));
      if (!os.nf_path) return res.status(404).json({ erro: 'Esta OS não tem nota fiscal anexada.' });
      await enviarArquivo(res, os.nf_path, os.nf_tipo, `nf-${os.numero}`);
    } catch (err) { falha(res, err, 'abrir a nota fiscal'); }
  });

  // Etapa 4: concluir.
  r.post('/os/:id/concluir', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const atual = await carregarOs(id);
      const data = dataIso(req.body?.data_conclusao) || hojeSantarem();
      if (data > hojeSantarem()) throw erroUso('A data de conclusão não pode ser no futuro.');
      if (data < atual.data_entrada) throw erroUso('A conclusão não pode ser antes da entrada.');
      const kmSaida = km(req.body?.km_saida, 'KM de saída');
      if (kmSaida !== null && atual.km !== null && kmSaida < atual.km) throw erroUso('KM de saída menor que o KM de entrada.');
      const os = await atualizar(id, ['pagamento', 'execucao'], {
        status: 'concluida', data_conclusao: data, km_saida: kmSaida,
        obs_conclusao: texto(req.body?.obs, 1000) || null, concluido_por: req.usuario.email,
      });
      await historico(id, req.usuario.email, 'Concluiu a OS', `${dataBr(data)}${kmSaida !== null ? ` · KM ${kmSaida}` : ''}`);
      // Preventiva do plano: a conclusão vira a "última execução" de todos os
      // itens ligados a esta OS (uma OS pode cobrir a revisão inteira).
      // Item "só uma vez" (ex.: primeiras 50 h) sai do plano depois de feito.
      const renovar = {
        ultima_data: data, ultimo_km: kmSaida ?? os.km ?? null, ultimo_horimetro: os.horimetro ?? null,
        os_aberta_id: null, atualizado_em: new Date().toISOString(),
      };
      try {
        const ligados = (await sb(`/rest/v1/frota_plano_itens?select=id&or=(os_aberta_id.eq.${id}${os.plano_item_id ? `,id.eq.${os.plano_item_id}` : ''})`)) || [];
        const ids = ligados.map((x) => x.id).join(',');
        if (ids) {
          await sb(`/rest/v1/frota_plano_itens?id=in.(${ids})`, { method: 'PATCH', body: renovar });
          // antes do SQL 008 a coluna "unico" não existe: ignora
          await sb(`/rest/v1/frota_plano_itens?id=in.(${ids})&unico=is.true`, { method: 'PATCH', body: { ativo: false } }).catch(() => null);
          await historico(id, req.usuario.email, 'Renovou o plano de manutenção', `${ligados.length} serviço(s)`);
        }
        // Agendamento de retorno ligado a esta OS fica como feito (antes do SQL 010 não faz nada).
        await sb(`/rest/v1/frota_agendamentos?os_id=eq.${id}&status=eq.agendado`, { method: 'PATCH', body: { status: 'feito', atualizado_em: new Date().toISOString() } }).catch(() => null);
      } catch (e) { console.warn('[os] plano não renovado:', e?.message || e); }
      delete os.nf_path;
      res.json({ os });
    } catch (err) { falha(res, err, 'concluir a OS'); }
  });

  // Cancelar (com motivo).
  // Lista de checagem da OS: incluir item, marcar feito / não feito, remover.
  const osAbertaParaChecklist = async (id) => {
    const [os] = (await sb(`/rest/v1/frota_os?id=eq.${id}&select=id,status`)) || [];
    if (!os) throw erroUso('OS não encontrada.', 404);
    if (!['cotacao', 'pagamento', 'execucao'].includes(os.status)) throw erroUso('A OS já foi encerrada.');
  };
  r.post('/os/:id/checklist', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const itens = [].concat(req.body?.itens || req.body?.item || []).map((x) => texto(x, 200)).filter(Boolean).slice(0, 200);
      if (!itens.length) throw erroUso('Escreva o item.');
      await osAbertaParaChecklist(id);
      const [ult] = (await sb(`/rest/v1/frota_os_checklist?os_id=eq.${id}&select=ordem&order=ordem.desc&limit=1`)) || [];
      let ordem = ult?.ordem || 0;
      const grupo = texto(req.body?.grupo, 150) || 'Incluídos na OS';
      await sb('/rest/v1/frota_os_checklist', { method: 'POST', body: itens.map((item) => ({ os_id: id, item, grupo, ordem: ++ordem })) });
      res.status(201).json({ ok: true });
    } catch (err) { falha(res, err, 'incluir na lista'); }
  });
  r.post('/os/:id/checklist/:cid', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id); const cid = idValido(req.params.cid);
      const situacao = ['pendente', 'feito', 'nao_feito'].includes(req.body?.situacao) ? req.body.situacao : null;
      if (!situacao) throw erroUso('Situação inválida.');
      await osAbertaParaChecklist(id);
      const [l] = (await sb(`/rest/v1/frota_os_checklist?id=eq.${cid}&os_id=eq.${id}&select=id`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' },
        body: {
          situacao, obs: req.body?.obs === undefined ? undefined : (texto(req.body.obs, 300) || null),
          marcado_por: situacao === 'pendente' ? null : req.usuario.email, marcado_em: situacao === 'pendente' ? null : new Date().toISOString(),
        },
      })) || [];
      if (!l) throw erroUso('Item não encontrado.', 404);
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'marcar o item'); }
  });
  r.post('/os/:id/checklist/:cid/remover', autenticar, gestor, async (req, res) => {
    try {
      const id = idValido(req.params.id); const cid = idValido(req.params.cid);
      await osAbertaParaChecklist(id);
      await sb(`/rest/v1/frota_os_checklist?id=eq.${cid}&os_id=eq.${id}`, { method: 'DELETE' });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'remover o item'); }
  });

  r.post('/os/:id/cancelar', autenticar, gestor, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const motivo = texto(req.body?.motivo, 500);
      if (!motivo) throw erroUso('Diga o motivo do cancelamento.');
      const os = await atualizar(id, ['cotacao', 'pagamento', 'execucao'], {
        status: 'cancelada', motivo_cancelamento: motivo, cancelado_por: req.usuario.email, cancelado_em: new Date().toISOString(),
      });
      await historico(id, req.usuario.email, 'Cancelou a OS', motivo);
      await sb(`/rest/v1/frota_plano_itens?os_aberta_id=eq.${id}`, { method: 'PATCH', body: { os_aberta_id: null } })
        .catch((e) => console.warn('[os] plano não liberado:', e?.message || e));
      delete os.nf_path;
      res.json({ os });
    } catch (err) { falha(res, err, 'cancelar a OS'); }
  });
}
