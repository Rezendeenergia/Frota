// Ordens de serviço (OS) de manutenção, em etapas:
//   cotacao   → OS aberta (inserção feita); recebe cotações e espera aprovação
//   pagamento → cotação aprovada; o pedido de pagamento sai sozinho e espera o financeiro
//   execucao  → pagamento registrado; serviço em andamento
//   concluida → veículo liberado; entra no histórico/BI
//   cancelada
//
// Banco: frota_os, frota_os_cotacoes, frota_os_historico no Supabase Abast
// (database/004_frota_os.sql; obras, peças, pedido de 9 dígitos e cadastro de
// fornecedores no 013_frota_compras_os.sql). Anexos no bucket privado frota-notas, pasta os/.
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
  sb, sbTodos, q, texto, dataIso, numero, hojeSantarem, placaLimpa, listaEmails, permitido,
  lerArquivoBase64, subirArquivo, enviarArquivo, enviarEmail, htmlEmail, moedaBr, dataBr,
} from './frotaComum.js';
import { METODOS_PAGAMENTO, lerFaixas, lerFornecedores, podeCadastrar } from './cadastros.js';
import { situacaoCotacoes, validarObras } from './comprasRegras.js';
import { identificar, placaDe } from './veiculoId.js';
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

const TEM_LETRA = /[a-z0-9]/i;

/** Texto das obras para e-mail e histórico: "440000001 (60%), 440000002 (40%)". */
export function textoObras(os) {
  if (os.obras?.length) return os.obras.map((o) => (os.obras.length > 1 ? `${o.numero} (${String(o.percentual).replace('.', ',')}%)` : o.numero)).join(', ');
  return os.sem_obra ? `Sem obra · ${os.centro_custo || '—'}` : 'A definir';
}

/** Confere as obras no cadastro e guarda as peças novas nele. `antes` = OS como estava (obra já usada continua valendo). */
async function prepararInsercao(dados, por, antes = null) {
  if (dados.obras?.length) {
    const cad = (await sb(`/rest/v1/frota_obras?numero=in.(${dados.obras.map((o) => o.numero).join(',')})&select=numero,ativa`)) || [];
    const jaUsadas = new Set((antes?.obras || []).map((o) => o.numero));
    for (const { numero: n } of dados.obras) {
      const o = cad.find((x) => x.numero === n);
      if (!o) throw erroUso(`A obra ${n} não está no cadastro. Confira o número ou inclua em Cadastros › Obras.`);
      if (!o.ativa && !jaUsadas.has(n)) throw erroUso(`A obra ${n} está encerrada. Se ela voltou, ative em Cadastros › Obras.`);
    }
  }
  if (dados.pecas.length) {
    const cad = await sb('/rest/v1/rpc/frota_cadastrar_pecas', { method: 'POST', body: { p_nomes: dados.pecas.map((p) => p.nome), p_por: por } });
    dados.pecas = dados.pecas.map((p, i) => {
      const c = cad.find((x) => Number(x.ordem) === i + 1);
      return { peca_id: c.peca_id, nome: c.nome, quantidade: p.quantidade };
    });
  }
  return dados;
}

/** O que falta para a OS poder ir à aprovação (lista vazia = pode). Vale ao pedir e ao aprovar. */
export function pendenciasAprovacao(os, cotacoes, faixas) {
  const falta = [];
  if (!cotacoes.length) falta.push('Inclua pelo menos uma cotação antes de pedir aprovação.');
  else {
    const s = situacaoCotacoes(cotacoes, faixas);
    if (s.faltam) falta.push(`A maior cotação é de ${moedaBr(s.maior)}: são necessárias cotações de ${s.minimo} fornecedores diferentes e há ${s.fornecedores}.`);
  }
  if (!os.obras?.length && !os.sem_obra) falta.push('Informe a obra da OS em "Corrigir dados".');
  return falta;
}

function somarDias(dia, n) {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Fornecedores conhecidos das peças pedidas na OS, com o último preço de cada peça. */
async function sugestoesDe(os) {
  const ids = [...new Set((os.pecas || []).map((p) => p.peca_id))];
  if (!ids.length) return [];
  const linhas = (await sb(`/rest/v1/frota_fornecedor_pecas?peca_id=in.(${ids.join(',')})&select=peca_id,ultimo_preco,ultimo_em,fornecedor:frota_fornecedores!inner(id,nome,ativo)&fornecedor.ativo=is.true&limit=1000`)) || [];
  const porForn = new Map();
  for (const l of linhas) {
    if (!porForn.has(l.fornecedor.id)) porForn.set(l.fornecedor.id, { id: l.fornecedor.id, nome: l.fornecedor.nome, pecas: [] });
    porForn.get(l.fornecedor.id).pecas.push({ peca_id: l.peca_id, preco: l.ultimo_preco, em: l.ultimo_em });
  }
  return [...porForn.values()].sort((a, b) => b.pecas.length - a.pecas.length || a.nome.localeCompare(b.nome, 'pt-BR')).slice(0, 10);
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
  const semObra = c.sem_obra === true;
  const { obras, erro: erroObra } = semObra ? { obras: [] } : validarObras(c.obras);
  if (erroObra) erros.push(erroObra);
  else if (!semObra && !obras.length) erros.push('Informe a obra (ou marque que a OS não é de obra).');
  const centro = texto(c.centro_custo, 80);
  if (semObra && !centro) erros.push('Diga o setor que paga esta OS (ex.: Diretoria).');
  const pecas = [].concat(c.pecas || []).slice(0, 50)
    .map((p) => ({ nome: texto(p?.nome, 150), quantidade: numero(p?.quantidade) ?? 1 })).filter((p) => p.nome);
  if (pecas.some((p) => !(p.quantidade > 0 && p.quantidade <= 100000))) erros.push('Quantidade de peça inválida.');
  if (pecas.some((p) => !TEM_LETRA.test(p.nome))) erros.push('Nome de peça inválido.');
  return {
    erros,
    dados: {
      placa, tipo, descricao, data_entrada: data, km: kmV, horimetro: hor,
      obras: semObra ? null : obras, sem_obra: semObra, pecas,
      // Com obra, o centro de custo antigo da OS fica como estava (não é enviado).
      ...(semObra ? { centro_custo: centro } : {}),
      oficina: texto(c.oficina, 150) || null,
    },
  };
}

async function avisar(tipo, os, base, extra = {}) {
  const link = `${base}/frota?aba=manutencao&sub=os&os=${os.id}`;
  const veic = await identificar(os.placa);
  const linhas = [
    ['OS', os.numero], ['Pedido de compra', os.pedido_numero], ...veic.linhas, ['Tipo', os.tipo], ['Obra', textoObras(os)],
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
    linhas.push(['Forma de pagamento', os.forma_pagamento || 'falta no cadastro do fornecedor'], ['Vencimento', dataBr(os.vencimento) || '—']);
    linhas.push(['Aprovado por', os.aprovado_por || '—']);
    return enviarEmail({
      para: financeiro(),
      tipo: 'os_pagamento',
      assunto: `Pedido de pagamento ${os.pedido_numero}: ${os.numero} · ${os.fornecedor} · ${moedaBr(os.valor_aprovado)}`,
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
      const [veiculos, forn, pecas, obras, faixas] = await Promise.all([
        sb('/rest/v1/vehicles?select=plate,model,brand,sector,km,status&order=plate.asc&limit=2000'),
        sbTodos('/rest/v1/frota_fornecedores?ativo=is.true&select=id,nome&order=nome.asc,id.asc'),
        sbTodos('/rest/v1/frota_pecas?ativo=is.true&select=nome&order=nome.asc,id.asc'),
        sbTodos('/rest/v1/frota_obras?ativa=is.true&select=numero,descricao,municipio&order=numero.asc'),
        lerFaixas(),
      ]);
      const ativos = (veiculos || []).filter((v) => v.plate && String(v.status || '').toLowerCase() !== 'inativo');
      res.json({
        veiculos: ativos.map((v) => ({ placa: v.plate, modelo: [v.brand, v.model].filter(Boolean).join(' '), setor: v.sector || '', km: v.km ?? null })),
        centrosCusto: [...new Set(ativos.map((v) => texto(v.sector, 80)).filter(Boolean))].sort(),
        fornecedores: forn.map((f) => f.nome),
        pecas: pecas.map((p) => p.nome),
        obras,
        faixasCotacao: faixas,
        tipos: TIPOS_OS,
        formasPagamento: METODOS_PAGAMENTO,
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
      const rows = await sb(`/rest/v1/frota_os?select=id,numero,pedido_numero,placa,centro_custo,obras,sem_obra,tipo,descricao,oficina,data_entrada,status,fornecedor,valor_aprovado,vencimento,data_conclusao,criado_por,atualizado_em&${f.join('&')}${f.length ? '&' : ''}order=data_entrada.desc,id.desc&limit=1000`);
      res.json({ ordens: rows || [] });
    } catch (err) { falha(res, err, 'carregar as OS'); }
  });

  // Uma OS com cotações e linha do tempo.
  r.get('/os/:id', autenticar, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const [os, cotacoes, hist] = await Promise.all([
        carregarOs(id),
        sb(`/rest/v1/frota_os_cotacoes?os_id=eq.${id}&select=id,fornecedor_id,fornecedor,valor,prazo_dias,obs,itens,anexo_tipo,criado_por,criado_em&order=valor.asc,id.asc`),
        sb(`/rest/v1/frota_os_historico?os_id=eq.${id}&select=em,por,acao,detalhe&order=em.asc,id.asc`),
      ]);
      const cotando = os.status === 'cotacao';
      const verPagamento = os.status === 'pagamento' && podeCadastrar(req.usuario.email);
      const [compras, checklist, sugestoes, faixas, fornecedores] = await Promise.all([
        sb(`/rest/v1/frota_compras_rua?os_id=eq.${id}&select=id,data_compra,descricao,fornecedor,valor,status`).catch(() => []),
        sb(`/rest/v1/frota_os_checklist?os_id=eq.${id}&select=*&order=ordem.asc,id.asc`).catch(() => null), // null = falta o SQL 009
        cotando ? sugestoesDe(os) : [],
        cotando ? lerFaixas() : null,
        verPagamento ? lerFornecedores([os.fornecedor_id]) : null,
      ]);
      delete os.nf_path;
      res.json({
        os, cotacoes: cotacoes || [], historico: hist || [], compras: compras || [], checklist, sugestoes,
        regraCotacao: cotando ? situacaoCotacoes(cotacoes || [], faixas) : null,
        fornecedorPagamento: fornecedores?.get(os.fornecedor_id) || null,
      });
    } catch (err) { falha(res, err, 'abrir a OS'); }
  });

  // Etapa 1: abrir OS.
  r.post('/os', autenticar, gestor, json, async (req, res) => {
    try {
      const { erros, dados } = validarInsercao(req.body || {});
      const veic = await placaDe(req.body?.placa); // aceita a TAG no lugar da placa
      if (veic.erro) erros.push(veic.erro); else dados.placa = veic.placa;
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });
      await prepararInsercao(dados, req.usuario.email);
      const [os] = await sb('/rest/v1/frota_os?select=*', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: { ...dados, criado_por: req.usuario.email },
      });
      await historico(os.id, req.usuario.email, 'Abriu a OS', `${os.tipo} · obra: ${textoObras(os)} · ${os.descricao.slice(0, 120)}`);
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
      const antes = await carregarOs(id);
      await prepararInsercao(dados, req.usuario.email, antes);
      const os = await atualizar(id, ['cotacao', 'pagamento', 'execucao'], dados);
      const mudouObra = textoObras(antes) !== textoObras(os);
      await historico(id, req.usuario.email, 'Corrigiu os dados da OS', mudouObra ? `obra: ${textoObras(antes)} → ${textoObras(os)}` : null);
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
      const itens = [].concat(c.itens || []).slice(0, 50)
        .map((i) => ({ nome: texto(i?.nome, 150), quantidade: numero(i?.quantidade) ?? 1, valor_unitario: numero(i?.valor_unitario) }))
        .filter((i) => i.nome);
      const soma = itens.reduce((s, i) => s + i.quantidade * (i.valor_unitario || 0), 0);
      const valor = numero(c.valor) ?? (soma || null); // total em branco = soma das peças
      const prazo = numero(c.prazo_dias);
      const erros = [];
      if (itens.some((i) => !TEM_LETRA.test(i.nome) || !(i.quantidade > 0 && i.quantidade <= 100000)
        || Number.isNaN(i.valor_unitario) || (i.valor_unitario !== null && i.valor_unitario < 0))) erros.push('Confira a quantidade e o preço das peças.');
      if (!TEM_LETRA.test(fornecedor)) erros.push('Informe o fornecedor.');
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
      // Uma operação só no banco: grava a cotação e guarda fornecedor, peças e preços no cadastro.
      const cot = await sb('/rest/v1/rpc/frota_incluir_cotacao', {
        method: 'POST',
        body: {
          p: {
            os_id: id, fornecedor, valor: Math.round(valor * 100) / 100, prazo_dias: prazo === null ? null : Math.round(prazo),
            obs: texto(c.obs, 500) || null, anexo_path, anexo_tipo: anexo?.tipo || null, itens, por: req.usuario.email,
          },
        },
      });
      await historico(id, req.usuario.email, 'Incluiu cotação', `${cot.fornecedor} · ${moedaBr(cot.valor)}`);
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
      const cotacoes = (await sb(`/rest/v1/frota_os_cotacoes?os_id=eq.${id}&select=fornecedor_id,fornecedor,valor,prazo_dias&order=valor.asc`)) || [];
      const falta = pendenciasAprovacao(os, cotacoes, await lerFaixas());
      if (falta.length) throw erroUso(falta.join(' '));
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
      const [atual, cotacoes, faixas] = await Promise.all([
        carregarOs(id), sb(`/rest/v1/frota_os_cotacoes?os_id=eq.${id}&select=id,fornecedor_id,fornecedor,valor`), lerFaixas(),
      ]);
      const c = (cotacoes || []).find((x) => x.id === cid);
      if (!c) throw erroUso('Cotação não encontrada.', 404);
      if (!podeAprovar(req.usuario.email, Number(c.valor)))
        throw erroUso(`Você aprova até ${moedaBr(alcadaDe(req.usuario.email).limite)}. Acima disso, peça a quem tem alçada maior, como a Presidência.`, 403);
      const falta = pendenciasAprovacao(atual, cotacoes, faixas);
      if (falta.length) throw erroUso(falta.join(' '));
      // O pedido de pagamento sai junto com a aprovação, já com o que o cadastro do fornecedor sabe.
      const forn = (await lerFornecedores([c.fornecedor_id])).get(c.fornecedor_id);
      const os = await atualizar(id, 'cotacao', {
        status: 'pagamento', cotacao_aprovada_id: c.id, fornecedor_id: c.fornecedor_id, fornecedor: c.fornecedor, valor_aprovado: c.valor,
        forma_pagamento: forn?.forma_pagamento || null,
        vencimento: forn?.prazo_pagamento_dias == null ? null : somarDias(hojeSantarem(), forn.prazo_pagamento_dias),
        aprovado_por: req.usuario.email, aprovado_em: new Date().toISOString(),
      });
      await historico(id, req.usuario.email, 'Aprovou a cotação', `${c.fornecedor} · ${moedaBr(c.valor)}${texto(req.body?.obs, 300) ? ` · ${texto(req.body.obs, 300)}` : ''}`);
      await historico(id, 'sistema', 'Gerou o pedido de pagamento', `pedido ${os.pedido_numero} · enviado ao financeiro`);
      avisarSemTravar('pagamento', os, req);
      res.json({ os });
    } catch (err) { falha(res, err, 'aprovar a cotação'); }
  });

  // Etapa 3: o financeiro registra o pagamento.
  r.post('/os/:id/pagamento', autenticar, pagador, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const atual = await carregarOs(id);
      if (atual.status !== 'pagamento') throw erroUso('Esta OS não está na etapa de pagamento.');
      const c = req.body || {};
      const erros = [];
      const forma = texto(c.forma_pagamento, 60);
      if (!METODOS_PAGAMENTO.includes(forma)) erros.push('Escolha a forma de pagamento.');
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
      await historico(id, req.usuario.email, 'Registrou o pagamento', `${forma}${venc ? ` · vence ${dataBr(venc)}` : ''}`);
      // Fornecedor ainda sem método no cadastro: aprende com este pagamento.
      if (os.fornecedor_id) {
        await sb(`/rest/v1/frota_fornecedores?id=eq.${os.fornecedor_id}&forma_pagamento=is.null`, {
          method: 'PATCH', body: { forma_pagamento: forma, pagamento_alterado_por: req.usuario.email, pagamento_alterado_em: new Date().toISOString() },
        }).catch((e) => console.warn('[os] método do fornecedor não guardado:', e?.message || e));
      }
      delete os.nf_path;
      res.json({ os });
    } catch (err) { falha(res, err, 'registrar o pagamento'); }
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
