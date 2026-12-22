// Tela "Cadastros": fornecedores, peças, obras e a regra de cotações; e o
// relatório "Rateio por obra" da Manutenção.
//
// Fornecedor e peça entram sozinhos quando uma cotação é incluída na OS
// (função frota_incluir_cotacao, database/013_frota_compras_os.sql). Aqui a
// pessoa completa: método de pagamento, CNPJ, contato e o que se costuma comprar.
//
// Rotas em /api/frota/cadastros/* e /api/frota/rateio. Tela em public/cadastros.js.

import express from 'express';
import { sb, sbTodos, q, texto, dataIso, numero } from './frotaComum.js';
import { acessoCompleto, ehSolicitante, exigir, modoAcessos, aprovador, recusar, temCargo } from './acessos.js';
import { FAIXAS_PADRAO, ratear, validarFaixas } from './comprasRegras.js';
import { lerPlanilhaObras, obraEncerrada } from './planilhaObras.js';

export const METODOS_PAGAMENTO = ['Pix', 'Boleto', 'Transferência bancária', 'Cartão corporativo', 'Dinheiro', 'Outro'];

/** Quem trabalha com compras: frota, compradores, financeiro e super admin do portal. */
export const podeCadastrar = (email) => ehSolicitante(email) || temCargo('cotacao', 'FROTA_GESTORES', email)
  || temCargo('pagamento', 'FROTA_GESTORES', email) || acessoCompleto(email);

/** A regra de cotações é um controle: só quem aprova qualquer valor (Presidência) ou super admin muda. */
export const podeMudarRegras = (email) => acessoCompleto(email)
  || (modoAcessos() === 'portal' && aprovador(email)?.limite === null);

const CAMPOS_FORN = 'id,nome,cnpj,telefone,email,cidade,forma_pagamento,dados_pagamento,prazo_pagamento_dias,pagamento_alterado_por,pagamento_alterado_em,obs,ativo';

function erroUso(msg, status = 400) { return Object.assign(new Error(msg), { status, uso: true }); }
function falha(res, err, contexto) {
  if (err?.uso) return res.status(err.status).json({ erro: err.message });
  console.error(`[cadastros] ${contexto}:`, err?.message || err);
  if (/23505/.test(err?.message)) return res.status(409).json({ erro: 'Já existe um cadastro com esse nome. Procure na lista, inclusive entre os inativos.' });
  res.status(err?.status || 502).json({ erro: err?.status === 503 ? err.message : `Falha ao ${contexto}. Tente de novo.` });
}
function idValido(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw erroUso('Cadastro inválido.');
  return n;
}
const agora = () => new Date().toISOString();

export async function lerFaixas() {
  const [c] = (await sb('/rest/v1/frota_config?chave=eq.cotacoes_minimas&select=valor')) || [];
  return validarFaixas(c?.valor).faixas || FAIXAS_PADRAO;
}

/** Fornecedores pelo id, com os dados de pagamento. Só para quem pode ver a tela que usa. */
export async function lerFornecedores(ids) {
  const unicos = [...new Set(ids.filter(Boolean))];
  if (!unicos.length) return new Map();
  const linhas = (await sb(`/rest/v1/frota_fornecedores?id=in.(${unicos.join(',')})&select=${CAMPOS_FORN}`)) || [];
  return new Map(linhas.map((f) => [f.id, f]));
}

export function validarFornecedor(c) {
  const erros = [];
  const nome = texto(c.nome, 150);
  if (!/[a-z0-9]/i.test(nome)) erros.push('Informe o nome do fornecedor.');
  const cnpj = String(c.cnpj ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (cnpj && cnpj.length !== 14 && cnpj.length !== 11) erros.push('CNPJ precisa ter 14 posições (ou CPF, 11).');
  const forma = texto(c.forma_pagamento, 60);
  if (forma && !METODOS_PAGAMENTO.includes(forma)) erros.push('Escolha o método de pagamento da lista.');
  const prazo = numero(c.prazo_pagamento_dias);
  if (Number.isNaN(prazo) || (prazo !== null && (!Number.isInteger(prazo) || prazo < 0 || prazo > 365))) erros.push('Prazo de pagamento inválido (0 a 365 dias).');
  return {
    erros,
    dados: {
      nome, cnpj: cnpj || null, telefone: texto(c.telefone, 40) || null, email: texto(c.email, 150) || null,
      cidade: texto(c.cidade, 80) || null, forma_pagamento: forma || null, dados_pagamento: texto(c.dados_pagamento, 500) || null,
      prazo_pagamento_dias: prazo, obs: texto(c.obs, 1000) || null, ativo: c.ativo !== false,
    },
  };
}

/** Soma o valor aprovado das OS por obra. OS sem obra vai para o centro de custo dela; sem nenhum dos dois, "A definir". */
export function montarRateio(ordens, obras) {
  const info = new Map(obras.map((o) => [o.numero, o]));
  const grupos = new Map();
  const somar = (chave, base, os, valor, percentual) => {
    if (!grupos.has(chave)) grupos.set(chave, { ...base, centavos: 0, ordens: [] });
    const g = grupos.get(chave);
    g.centavos += Math.round(valor * 100);
    g.ordens.push({ id: os.id, numero: os.numero, pedido: os.pedido_numero, placa: os.placa, fornecedor: os.fornecedor, aprovadoEm: os.aprovado_em, percentual, valor });
  };
  for (const os of ordens) {
    if (os.obras?.length) {
      for (const p of ratear(os.valor_aprovado, os.obras)) {
        const o = info.get(p.numero);
        somar(`o:${p.numero}`, { tipo: 'obra', obra: p.numero, descricao: o?.descricao || '', municipio: o?.municipio || '' }, os, p.valor, p.percentual);
      }
    } else if (os.sem_obra) {
      const cc = os.centro_custo || 'Sem centro de custo';
      somar(`c:${cc}`, { tipo: 'sem_obra', obra: '', descricao: cc, municipio: '' }, os, Number(os.valor_aprovado), 100);
    } else {
      somar('x', { tipo: 'a_definir', obra: '', descricao: 'OS sem obra informada', municipio: '' }, os, Number(os.valor_aprovado), 100);
    }
  }
  const ordem = { a_definir: 0, obra: 1, sem_obra: 2 };
  const linhas = [...grupos.values()].map(({ centavos, ...g }) => ({ ...g, valor: centavos / 100 }))
    .sort((a, b) => ordem[a.tipo] - ordem[b.tipo] || b.valor - a.valor);
  return { linhas, total: Math.round(ordens.reduce((s, o) => s + Number(o.valor_aprovado) * 100, 0)) / 100 };
}

export function registrarCadastros(r, autenticar) {
  const json = express.json({ limit: '15mb' });
  const cadastrador = exigir(podeCadastrar, 'Só frota, compradores e financeiro podem ver e mudar os cadastros.');

  // ---------------- Fornecedores ----------------
  r.get('/cadastros/fornecedores', autenticar, cadastrador, async (req, res) => {
    try {
      const [forn, vinc] = await Promise.all([
        sbTodos(`/rest/v1/frota_fornecedores?select=${CAMPOS_FORN}&order=nome.asc,id.asc`),
        sbTodos('/rest/v1/frota_fornecedor_pecas?select=fornecedor_id,peca_id&order=fornecedor_id.asc,peca_id.asc'),
      ]);
      const conta = {};
      for (const v of vinc) conta[v.fornecedor_id] = (conta[v.fornecedor_id] || 0) + 1;
      res.json({ fornecedores: forn.map((f) => ({ ...f, pecas: conta[f.id] || 0 })), metodos: METODOS_PAGAMENTO });
    } catch (err) { falha(res, err, 'carregar os fornecedores'); }
  });

  r.get('/cadastros/fornecedores/:id', autenticar, cadastrador, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const [[f], pecas, cotacoes] = await Promise.all([
        sb(`/rest/v1/frota_fornecedores?id=eq.${id}&select=${CAMPOS_FORN}`),
        sb(`/rest/v1/frota_fornecedor_pecas?fornecedor_id=eq.${id}&select=peca_id,ultimo_preco,ultimo_em,ultima_os_id,peca:frota_pecas(nome,unidade)&limit=1000`),
        sb(`/rest/v1/frota_os_cotacoes?fornecedor_id=eq.${id}&select=id,valor,criado_em,os:frota_os(id,numero,placa,cotacao_aprovada_id)&order=criado_em.desc,id.desc&limit=30`),
      ]);
      if (!f) throw erroUso('Fornecedor não encontrado.', 404);
      res.json({
        fornecedor: f,
        pecas: (pecas || []).sort((a, b) => a.peca.nome.localeCompare(b.peca.nome, 'pt-BR')),
        cotacoes: (cotacoes || []).map((c) => ({ valor: c.valor, em: c.criado_em, os_id: c.os.id, numero: c.os.numero, placa: c.os.placa, aprovada: c.os.cotacao_aprovada_id === c.id })),
      });
    } catch (err) { falha(res, err, 'abrir o fornecedor'); }
  });

  const salvarFornecedor = async (req, res) => {
    try {
      const { erros, dados } = validarFornecedor(req.body || {});
      if (erros.length) throw erroUso(erros.join(' '));
      const por = req.usuario.email;
      const marca = { pagamento_alterado_por: por, pagamento_alterado_em: agora() };
      const prefer = { Prefer: 'return=representation' };
      let f;
      if (req.params.id) {
        const id = idValido(req.params.id);
        const [atual] = (await sb(`/rest/v1/frota_fornecedores?id=eq.${id}&select=forma_pagamento,dados_pagamento`)) || [];
        if (!atual) throw erroUso('Fornecedor não encontrado.', 404);
        const mudou = atual.forma_pagamento !== dados.forma_pagamento || atual.dados_pagamento !== dados.dados_pagamento;
        [f] = await sb(`/rest/v1/frota_fornecedores?id=eq.${id}&select=${CAMPOS_FORN}`, {
          method: 'PATCH', headers: prefer, body: { ...dados, ...(mudou ? marca : {}), atualizado_por: por, atualizado_em: agora() },
        });
        if (mudou) console.log(`[cadastros] pagamento do fornecedor ${id} alterado por ${por}`);
      } else {
        [f] = await sb(`/rest/v1/frota_fornecedores?select=${CAMPOS_FORN}`, {
          method: 'POST', headers: prefer, body: { ...dados, ...(dados.forma_pagamento || dados.dados_pagamento ? marca : {}), criado_por: por },
        });
      }
      res.status(req.params.id ? 200 : 201).json({ fornecedor: f });
    } catch (err) { falha(res, err, 'salvar o fornecedor'); }
  };
  r.post('/cadastros/fornecedores', autenticar, cadastrador, json, salvarFornecedor);
  r.post('/cadastros/fornecedores/:id', autenticar, cadastrador, json, salvarFornecedor);

  // O que se costuma comprar do fornecedor (a peça é criada se não existir).
  r.post('/cadastros/fornecedores/:id/pecas', autenticar, cadastrador, json, async (req, res) => {
    try {
      const id = idValido(req.params.id);
      const nome = texto(req.body?.nome, 150);
      if (!/[a-z0-9]/i.test(nome)) throw erroUso('Informe a peça.');
      const preco = numero(req.body?.preco);
      if (Number.isNaN(preco) || (preco !== null && preco < 0)) throw erroUso('Preço inválido.');
      const [p] = await sb('/rest/v1/rpc/frota_cadastrar_pecas', { method: 'POST', body: { p_nomes: [nome], p_por: req.usuario.email } });
      await sb('/rest/v1/frota_fornecedor_pecas?on_conflict=fornecedor_id,peca_id', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
        body: { fornecedor_id: id, peca_id: p.peca_id, ...(preco === null ? {} : { ultimo_preco: preco, ultimo_em: agora() }) },
      });
      res.status(201).json({ ok: true });
    } catch (err) { falha(res, err, 'incluir a peça'); }
  });
  r.post('/cadastros/fornecedores/:id/pecas/:pid/remover', autenticar, cadastrador, async (req, res) => {
    try {
      await sb(`/rest/v1/frota_fornecedor_pecas?fornecedor_id=eq.${idValido(req.params.id)}&peca_id=eq.${idValido(req.params.pid)}`, { method: 'DELETE' });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'tirar a peça do fornecedor'); }
  });

  // ---------------- Peças ----------------
  r.get('/cadastros/pecas', autenticar, cadastrador, async (req, res) => {
    try {
      const [pecas, vinc] = await Promise.all([
        sbTodos('/rest/v1/frota_pecas?select=id,nome,unidade,obs,ativo&order=nome.asc,id.asc'),
        sbTodos('/rest/v1/frota_fornecedor_pecas?select=peca_id,ultimo_preco,ultimo_em,fornecedor:frota_fornecedores(id,nome)&order=peca_id.asc,fornecedor_id.asc'),
      ]);
      const porPeca = {};
      for (const v of vinc) (porPeca[v.peca_id] ||= []).push({ id: v.fornecedor.id, nome: v.fornecedor.nome, preco: v.ultimo_preco, em: v.ultimo_em });
      for (const l of Object.values(porPeca)) l.sort((a, b) => (a.preco ?? Infinity) - (b.preco ?? Infinity));
      res.json({ pecas: pecas.map((p) => ({ ...p, fornecedores: porPeca[p.id] || [] })) });
    } catch (err) { falha(res, err, 'carregar as peças'); }
  });
  const salvarPeca = async (req, res) => {
    try {
      const nome = texto(req.body?.nome, 150);
      if (!/[a-z0-9]/i.test(nome)) throw erroUso('Informe o nome da peça.');
      const dados = { nome, unidade: texto(req.body?.unidade, 20) || null, obs: texto(req.body?.obs, 500) || null, ativo: req.body?.ativo !== false };
      if (req.params.id) await sb(`/rest/v1/frota_pecas?id=eq.${idValido(req.params.id)}`, { method: 'PATCH', body: { ...dados, atualizado_em: agora() } });
      else await sb('/rest/v1/frota_pecas', { method: 'POST', body: { ...dados, criado_por: req.usuario.email } });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'salvar a peça'); }
  };
  r.post('/cadastros/pecas', autenticar, cadastrador, json, salvarPeca);
  r.post('/cadastros/pecas/:id', autenticar, cadastrador, json, salvarPeca);

  // ---------------- Obras ----------------
  r.get('/cadastros/obras', autenticar, cadastrador, async (req, res) => {
    try {
      res.json({ obras: await sbTodos('/rest/v1/frota_obras?select=numero,descricao,municipio,tipo,situacao,ativa,atualizado_em&order=ativa.desc,numero.asc') });
    } catch (err) { falha(res, err, 'carregar as obras'); }
  });
  r.post('/cadastros/obras', autenticar, cadastrador, json, async (req, res) => {
    try {
      const c = req.body || {};
      const num = String(c.numero ?? '').trim();
      if (!/^\d{6,12}$/.test(num)) throw erroUso('O número da obra tem só dígitos (ex.: 440000001).');
      await sb('/rest/v1/frota_obras?on_conflict=numero', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
        body: {
          numero: num, descricao: texto(c.descricao, 200) || null, municipio: texto(c.municipio, 80) || null,
          ativa: c.ativa !== false, atualizado_por: req.usuario.email, atualizado_em: agora(),
        },
      });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'salvar a obra'); }
  });
  // Atualiza pela planilha da operação. Não apaga obra que não está nela.
  r.post('/cadastros/obras/importar', autenticar, cadastrador, json, async (req, res) => {
    try {
      const lidas = lerPlanilhaObras(Buffer.from(String(req.body?.arquivoBase64 || ''), 'base64'));
      if (!lidas.length) throw erroUso('Não achei obras na planilha. Ela precisa ter a coluna "Nota" (ou "Obra") com o número e ao menos mais uma, como "Descrição da obra".');
      const atuais = new Map((await sbTodos('/rest/v1/frota_obras?select=numero,descricao,municipio,tipo,situacao,ativa&order=numero.asc')).map((o) => [o.numero, o]));
      const linhas = lidas.map((o) => {
        const a = atuais.get(o.numero);
        // Só mexe em "ativa" quando a situação mudou: respeita quem ligou ou desligou a obra na tela.
        const ativa = a && (!o.situacao || a.situacao === o.situacao) ? a.ativa : !obraEncerrada(o.situacao);
        return {
          numero: o.numero, descricao: o.descricao ?? a?.descricao ?? null, municipio: o.municipio ?? a?.municipio ?? null,
          tipo: o.tipo ?? a?.tipo ?? null, situacao: o.situacao ?? a?.situacao ?? null, ativa,
          atualizado_por: req.usuario.email, atualizado_em: agora(),
        };
      });
      await sb('/rest/v1/frota_obras?on_conflict=numero', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: linhas });
      const novas = lidas.filter((o) => !atuais.has(o.numero)).length;
      res.json({ novas, atualizadas: lidas.length - novas, ativas: linhas.filter((o) => o.ativa).length });
    } catch (err) { falha(res, err, 'importar as obras'); }
  });

  // ---------------- Regra de cotações ----------------
  r.get('/cadastros/regras', autenticar, cadastrador, async (req, res) => {
    try {
      const [c] = (await sb('/rest/v1/frota_config?chave=eq.cotacoes_minimas&select=atualizado_por,atualizado_em')) || [];
      res.json({ faixas: await lerFaixas(), alteradoPor: c?.atualizado_por || null, alteradoEm: c?.atualizado_em || null, podeMudar: podeMudarRegras(req.usuario.email) });
    } catch (err) { falha(res, err, 'carregar as regras'); }
  });
  r.post('/cadastros/regras', autenticar, json, async (req, res) => {
    try {
      if (!podeMudarRegras(req.usuario.email)) return recusar(res, 'Só quem aprova qualquer valor (Presidência) ou é super admin no Portal Rezende muda esta regra.');
      const lista = (Array.isArray(req.body?.faixas) ? req.body.faixas : []).map((f) => ({ ate: numero(f?.ate), minimo: f?.minimo }));
      const { faixas, erro } = validarFaixas(lista);
      if (erro) throw erroUso(erro);
      await sb('/rest/v1/frota_config?on_conflict=chave', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
        body: { chave: 'cotacoes_minimas', valor: faixas, atualizado_por: req.usuario.email, atualizado_em: agora() },
      });
      console.log(`[cadastros] regra de cotações alterada por ${req.usuario.email}: ${JSON.stringify(faixas)}`);
      res.json({ faixas });
    } catch (err) { falha(res, err, 'salvar a regra'); }
  });

  // ---------------- Rateio por obra ----------------
  r.get('/rateio', autenticar, async (req, res) => {
    try {
      const de = dataIso(req.query.de); const ate = dataIso(req.query.ate);
      const f = [];
      // aprovado_em tem hora: compara no fuso de Santarém (UTC−3)
      if (de) f.push(`aprovado_em=gte.${q(`${de}T00:00:00-03:00`)}`);
      if (ate) f.push(`aprovado_em=lte.${q(`${ate}T23:59:59.999-03:00`)}`);
      const [ordens, obras] = await Promise.all([
        sbTodos(`/rest/v1/frota_os?select=id,numero,pedido_numero,placa,fornecedor,valor_aprovado,aprovado_em,obras,sem_obra,centro_custo&status=neq.cancelada&valor_aprovado=not.is.null&${f.map((x) => `${x}&`).join('')}order=aprovado_em.asc,id.asc`),
        sbTodos('/rest/v1/frota_obras?select=numero,descricao,municipio&order=numero.asc'),
      ]);
      res.json(montarRateio(ordens, obras));
    } catch (err) { falha(res, err, 'montar o rateio'); }
  });
}
