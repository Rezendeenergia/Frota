// Peças e serviços comprados na rua.
//
// Tela de celular para os colaboradores de campo lançarem, na hora, toda
// compra feita fora (peça, serviço, borracharia…) com placa, KM, fornecedor,
// valor e foto da nota. O setor de frota confere cada lançamento.
// Assim o financeiro não é pego de surpresa por conta que ninguém conhecia.
//
// Banco: tabela frota_compras_rua e bucket privado frota-notas no Supabase
// Abast (ver database/003_frota_compras_rua.sql). Só o servidor acessa.
//
// Variáveis opcionais (Render):
//   FROTA_CONFERENTES     — e-mails (separados por vírgula) que podem conferir
//                           ou recusar lançamentos. Vazio = qualquer pessoa
//                           logada na Central da Frota.
//   FROTA_EMAIL_REMETENTE — caixa que envia o aviso de nova compra (o app do
//                           Azure precisa da permissão Mail.Send).
//   FROTA_EMAIL_AVISO     — quem recebe o aviso (frota, financeiro…), separado
//                           por vírgula. Sem as duas, não envia e-mail.

import express from 'express';
import crypto from 'node:crypto';
import { ConfidentialClientApplication } from '@azure/msal-node';

const SB_URL = (process.env.RAST_SUPABASE_URL || 'https://horvznvaytzhwrmwjwxv.supabase.co').replace(/\/$/, '');
const SB_KEY = process.env.RAST_SUPABASE_SERVICE_KEY || '';
const BUCKET = 'frota-notas';
const TABELA = 'frota_compras_rua';

export const CATEGORIAS = [
  'Peças',
  'Serviço mecânico',
  'Pneus / borracharia',
  'Elétrica / bateria',
  'Óleo e lubrificantes',
  'Funilaria / pintura',
  'Lavagem',
  'Acessórios',
  'Guincho / reboque',
  'Outros',
];

export const FORMAS_PAGAMENTO = [
  'Cartão corporativo',
  'Pix da empresa',
  'Dinheiro do colaborador (reembolso)',
  'Faturado / boleto para a empresa',
  'Ainda não pago (fornecedor vai cobrar)',
  'Outro',
];

const TIPOS_ARQUIVO = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };
const MAX_ARQUIVO = 10 * 1024 * 1024;

// ---------------- Supabase ----------------
const q = (v) => encodeURIComponent(String(v));

async function sb(caminho, { method = 'GET', body, headers = {}, raw = false } = {}) {
  if (!SB_KEY) throw Object.assign(new Error('Banco não configurado (RAST_SUPABASE_SERVICE_KEY).'), { status: 503 });
  const ehBinario = body instanceof Uint8Array;
  const res = await fetch(`${SB_URL}${caminho}`, {
    method,
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${SB_KEY}`,
      ...(body !== undefined && !ehBinario ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : ehBinario ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Supabase ${method} ${caminho.split('?')[0]}: ${res.status} ${txt.slice(0, 200)}`);
  }
  if (raw) return res;
  if (res.status === 204) return null;
  const t = await res.text();
  return t ? JSON.parse(t) : null;
}

// ---------------- Validação ----------------
function texto(v, max = 300) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function dataIso(v) {
  const s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : s;
}
function hojeSantarem() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santarem' }).format(new Date());
}
function numero(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  let t = String(v).trim().replace(/[R$\s]/g, '');
  // "1.234,56" ou "150,5" → vírgula é o decimal; "150.50" → ponto é o decimal.
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (!/^\d+\.\d{1,2}$/.test(t)) t = t.replace(/\./g, '');
  const n = t === '' ? NaN : Number(t);
  return Number.isFinite(n) ? n : NaN;
}

export function validarCompra(c, hoje = hojeSantarem()) {
  const erros = [];
  const data = dataIso(c.data_compra);
  if (!data) erros.push('Informe a data da compra.');
  else if (data > hoje) erros.push('A data da compra não pode ser no futuro.');

  const placa = texto(c.placa, 20).toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!placa) erros.push('Escolha a placa.');

  const categoria = texto(c.categoria, 60);
  if (!CATEGORIAS.includes(categoria)) erros.push('Escolha a categoria.');

  const km = numero(c.km);
  if (Number.isNaN(km) || (km !== null && (km < 0 || km > 10_000_000))) erros.push('KM inválido.');

  const fornecedor = texto(c.fornecedor, 150);
  if (!fornecedor) erros.push('Informe o fornecedor (onde comprou).');

  const descricao = texto(c.descricao, 1000);
  if (descricao.length < 3) erros.push('Descreva o que foi comprado ou feito.');

  const valor = numero(c.valor);
  if (valor === null || Number.isNaN(valor) || valor <= 0) erros.push('Informe o valor pago.');
  else if (valor > 1_000_000) erros.push('Valor alto demais; confira.');

  const forma = texto(c.forma_pagamento, 60);
  if (!FORMAS_PAGAMENTO.includes(forma)) erros.push('Escolha a forma de pagamento.');

  return {
    erros,
    dados: {
      data_compra: data,
      placa,
      categoria,
      km: km === null || Number.isNaN(km) ? null : Math.round(km),
      fornecedor,
      cidade: texto(c.cidade, 80) || null,
      descricao,
      valor: valor === null || Number.isNaN(valor) ? null : Math.round(valor * 100) / 100,
      forma_pagamento: forma,
      numero_nota: texto(c.numero_nota, 60) || null,
    },
  };
}

function listaEmails(v) {
  return String(v || '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
}
function podeConferir(email) {
  const lista = listaEmails(process.env.FROTA_CONFERENTES);
  return lista.length === 0 || lista.includes(String(email || '').toLowerCase());
}

// ---------------- E-mail de aviso (opcional) ----------------
let _msal = null;
async function tokenGraph() {
  const { SHAREPOINT_CLIENT_ID: id, SHAREPOINT_CLIENT_SECRET: seg, SHAREPOINT_TENANT_ID: ten } = process.env;
  if (!id || !seg || !ten) throw new Error('Credenciais do Azure não configuradas.');
  _msal ||= new ConfidentialClientApplication({ auth: { clientId: id, clientSecret: seg, authority: `https://login.microsoftonline.com/${ten}` } });
  const r = await _msal.acquireTokenByClientCredential({ scopes: ['https://graph.microsoft.com/.default'] });
  return r.accessToken;
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const moedaBr = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataBr = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

async function avisarPorEmail(reg, linkBase) {
  const remetente = process.env.FROTA_EMAIL_REMETENTE;
  const para = listaEmails(process.env.FROTA_EMAIL_AVISO);
  if (!remetente || !para.length) return;
  const linhas = [
    ['Placa', reg.placa], ['Data', dataBr(reg.data_compra)], ['Categoria', reg.categoria],
    ['O que foi comprado', reg.descricao], ['Fornecedor', reg.fornecedor + (reg.cidade ? ` (${reg.cidade})` : '')],
    ['Valor', moedaBr(reg.valor)], ['Pagamento', reg.forma_pagamento], ['KM', reg.km ?? '—'],
    ['Nota', reg.numero_nota || '—'], ['Lançado por', reg.criado_por_nome || reg.criado_por_email],
  ];
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1d2433">
    <h2 style="color:#F7931E;margin:0 0 8px">Nova compra na rua — ${escHtml(reg.placa)}</h2>
    <table cellpadding="6" style="border-collapse:collapse">${linhas.map(([k, v]) =>
      `<tr><td style="color:#667;border-bottom:1px solid #eee">${escHtml(k)}</td><td style="border-bottom:1px solid #eee"><b>${escHtml(v)}</b></td></tr>`).join('')}</table>
    <p><a href="${escHtml(linkBase)}/frota?aba=compras">Abrir na Central da Frota para conferir</a></p></div>`;
  const token = await tokenGraph();
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(remetente)}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject: `Compra na rua: ${reg.placa} · ${moedaBr(reg.valor)} · ${reg.fornecedor}`,
        body: { contentType: 'HTML', content: html },
        toRecipients: para.map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: false,
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`sendMail ${res.status}`);
}

// ---------------- Rotas ----------------
const CAMPOS = 'id,criado_em,criado_por_email,criado_por_nome,data_compra,placa,categoria,km,fornecedor,cidade,descricao,valor,forma_pagamento,numero_nota,foto_tipo,status,conferido_por,conferido_em,obs_conferencia,os_numero';

function falha(res, err, contexto) {
  console.error(`[compras-rua] ${contexto}:`, err?.message || err);
  res.status(err?.status || 502).json({ erro: err?.status === 503 ? err.message : `Falha ao ${contexto}. Tente de novo.` });
}

/**
 * Registra as rotas em /api/frota/compras-rua no router da Central da Frota.
 * Chame ANTES do r.use(express.json()) geral: o lançamento traz a foto da nota
 * e precisa de limite maior que o padrão (100 KB).
 */
export function registrarComprasRua(r, autenticar) {
  // Listas para o formulário: placas (do Abast), categorias e formas de pagamento.
  r.get('/compras-rua/opcoes', autenticar, async (req, res) => {
    try {
      const veiculos = await sb('/rest/v1/vehicles?select=plate,model,brand,sector,km,status&order=plate.asc&limit=2000');
      res.json({
        veiculos: (veiculos || [])
          .filter((v) => v.plate && String(v.status || '').toLowerCase() !== 'inativo')
          .map((v) => ({ placa: v.plate, modelo: [v.brand, v.model].filter(Boolean).join(' '), setor: v.sector || '', km: v.km ?? null })),
        categorias: CATEGORIAS,
        formasPagamento: FORMAS_PAGAMENTO,
        podeConferir: podeConferir(req.usuario.email),
        hoje: hojeSantarem(),
      });
    } catch (err) { falha(res, err, 'carregar as opções'); }
  });

  // Lista. Quem não confere vê só os próprios lançamentos.
  r.get('/compras-rua', autenticar, async (req, res) => {
    try {
      const filtros = [];
      const conf = podeConferir(req.usuario.email);
      if (!conf || req.query.meus === '1') filtros.push(`criado_por_email=eq.${q(req.usuario.email)}`);
      if (['a_conferir', 'conferido', 'recusado'].includes(req.query.status)) filtros.push(`status=eq.${req.query.status}`);
      const de = dataIso(req.query.de); const ate = dataIso(req.query.ate);
      if (de) filtros.push(`data_compra=gte.${de}`);
      if (ate) filtros.push(`data_compra=lte.${ate}`);
      const placa = texto(req.query.placa, 20).toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (placa) filtros.push(`placa=eq.${q(placa)}`);
      const rows = await sb(`/rest/v1/${TABELA}?select=${CAMPOS}&${filtros.join('&')}${filtros.length ? '&' : ''}order=data_compra.desc,id.desc&limit=1000`);
      res.json({ registros: rows || [], podeConferir: conf });
    } catch (err) { falha(res, err, 'carregar os lançamentos'); }
  });

  // Novo lançamento (JSON com a foto/PDF em base64).
  r.post('/compras-rua', autenticar, express.json({ limit: '15mb' }), async (req, res) => {
    try {
      const corpo = req.body || {};
      const { erros, dados } = validarCompra(corpo);

      const tipo = String(corpo.arquivoTipo || '').toLowerCase();
      const bytes = corpo.arquivoBase64 ? new Uint8Array(Buffer.from(String(corpo.arquivoBase64), 'base64')) : null;
      if (!bytes || !bytes.length) erros.push('Tire a foto da nota (ou anexe o PDF).');
      else if (!TIPOS_ARQUIVO[tipo]) erros.push('A nota precisa ser foto (JPG/PNG) ou PDF.');
      else if (bytes.length > MAX_ARQUIVO) erros.push('Arquivo da nota maior que 10 MB.');
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });

      const caminho = `${dados.data_compra.slice(0, 7)}/${dados.placa}_${dados.data_compra}_${crypto.randomBytes(6).toString('hex')}.${TIPOS_ARQUIVO[tipo]}`;
      await sb(`/storage/v1/object/${BUCKET}/${caminho.split('/').map(q).join('/')}`, {
        method: 'POST', body: bytes, headers: { 'Content-Type': tipo },
      });

      const [reg] = await sb(`/rest/v1/${TABELA}?select=${CAMPOS}`, {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          ...dados,
          foto_path: caminho,
          foto_tipo: tipo,
          criado_por_email: req.usuario.email,
          criado_por_nome: req.usuario.nome || null,
        },
      });
      console.log(`[compras-rua] novo #${reg.id} ${reg.placa} por ${req.usuario.email}`);

      const base = `${req.protocol}://${req.get('host')}`;
      avisarPorEmail(reg, base).catch((e) => console.warn('[compras-rua] aviso por e-mail não enviado:', e?.message || e));

      res.status(201).json({ registro: reg, mensagem: 'Compra registrada. Obrigado!' });
    } catch (err) { falha(res, err, 'salvar a compra'); }
  });

  // Foto/PDF da nota (passa pelo servidor; o bucket é privado).
  r.get('/compras-rua/:id/nota', autenticar, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ erro: 'Lançamento inválido.' });
      const [reg] = await sb(`/rest/v1/${TABELA}?id=eq.${id}&select=foto_path,foto_tipo,criado_por_email`) || [];
      if (!reg?.foto_path) return res.status(404).json({ erro: 'Nota não encontrada.' });
      if (!podeConferir(req.usuario.email) && reg.criado_por_email !== req.usuario.email)
        return res.status(403).json({ erro: 'Sem acesso a este lançamento.' });
      const arq = await sb(`/storage/v1/object/${BUCKET}/${reg.foto_path.split('/').map(q).join('/')}`, { raw: true });
      res.setHeader('Content-Type', reg.foto_tipo || 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.setHeader('Content-Disposition', `inline; filename="nota-${id}.${TIPOS_ARQUIVO[reg.foto_tipo] || 'bin'}"`);
      res.send(Buffer.from(await arq.arrayBuffer()));
    } catch (err) { falha(res, err, 'abrir a nota'); }
  });

  // Conferir / recusar / voltar para "a conferir".
  r.post('/compras-rua/:id/conferir', autenticar, express.json(), async (req, res) => {
    try {
      if (!podeConferir(req.usuario.email)) return res.status(403).json({ erro: 'Só o setor de frota pode conferir lançamentos.' });
      const id = Number(req.params.id);
      const status = String(req.body?.status || '');
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ erro: 'Lançamento inválido.' });
      if (!['a_conferir', 'conferido', 'recusado'].includes(status)) return res.status(400).json({ erro: 'Situação inválida.' });
      const obs = texto(req.body?.obs, 500) || null;
      if (status === 'recusado' && !obs) return res.status(400).json({ erro: 'Diga o motivo da recusa.' });
      const voltar = status === 'a_conferir';
      const [reg] = await sb(`/rest/v1/${TABELA}?id=eq.${id}&select=${CAMPOS}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: {
          status,
          obs_conferencia: obs,
          os_numero: texto(req.body?.os_numero, 40) || null,
          conferido_por: voltar ? null : req.usuario.email,
          conferido_em: voltar ? null : new Date().toISOString(),
        },
      }) || [];
      if (!reg) return res.status(404).json({ erro: 'Lançamento não encontrado.' });
      res.json({ registro: reg });
    } catch (err) { falha(res, err, 'conferir o lançamento'); }
  });
}
