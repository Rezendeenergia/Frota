// Funções comuns dos módulos de lançamento da Central da Frota
// (compras da rua, ordens de serviço…): acesso ao Supabase Abast com a chave
// de serviço, validação de campos, datas no fuso de Santarém e e-mail.

import { ConfidentialClientApplication } from '@azure/msal-node';

const SB_URL = (process.env.RAST_SUPABASE_URL || 'https://horvznvaytzhwrmwjwxv.supabase.co').replace(/\/$/, '');
const SB_KEY = process.env.RAST_SUPABASE_SERVICE_KEY || '';

export const BUCKET = 'frota-notas';
export const TIPOS_ARQUIVO = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };
export const MAX_ARQUIVO = 10 * 1024 * 1024;

export const q = (v) => encodeURIComponent(String(v));

/** Chamada ao Supabase (REST ou Storage). `raw` devolve a Response. */
export async function sb(caminho, { method = 'GET', body, headers = {}, raw = false } = {}) {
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

/** GET paginado (o Supabase devolve no máx. 1000 linhas por vez). A consulta precisa de `order` com desempate. */
export async function sbTodos(caminho, max = 100000) {
  const todas = [];
  const sep = caminho.includes('?') ? '&' : '?';
  for (let off = 0; off < max; off += 1000) {
    const pag = (await sb(`${caminho}${sep}limit=1000&offset=${off}`)) || [];
    todas.push(...pag);
    if (pag.length < 1000) break;
  }
  return todas;
}

/** Sobe um arquivo (foto/PDF) em base64 para o bucket. Devolve { caminho, tipo } ou lança erro de validação. */
export function lerArquivoBase64(base64, tipo) {
  tipo = String(tipo || '').toLowerCase();
  const bytes = base64 ? new Uint8Array(Buffer.from(String(base64), 'base64')) : null;
  if (!bytes || !bytes.length) return { erro: 'vazio' };
  if (!TIPOS_ARQUIVO[tipo]) return { erro: 'O arquivo precisa ser foto (JPG/PNG) ou PDF.' };
  if (bytes.length > MAX_ARQUIVO) return { erro: 'Arquivo maior que 10 MB.' };
  return { bytes, tipo, ext: TIPOS_ARQUIVO[tipo] };
}
export async function subirArquivo(caminho, bytes, tipo, { bucket = BUCKET, substituir = false } = {}) {
  await sb(`/storage/v1/object/${bucket}/${caminho.split('/').map(q).join('/')}`, {
    method: 'POST', body: bytes, headers: { 'Content-Type': tipo, ...(substituir ? { 'x-upsert': 'true' } : {}) },
  });
}
/** Envia ao navegador um arquivo do bucket (o bucket é privado). */
/** Manda o arquivo privado para o navegador: aberto na tela ou, com `baixar`, como download. */
export async function enviarArquivo(res, caminho, tipo, nome, bucket = BUCKET, { baixar = false } = {}) {
  const arq = await sb(`/storage/v1/object/${bucket}/${caminho.split('/').map(q).join('/')}`, { raw: true });
  res.setHeader('Content-Type', tipo || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('Content-Disposition', `${baixar ? 'attachment' : 'inline'}; filename="${nome}.${TIPOS_ARQUIVO[tipo] || 'bin'}"`);
  res.send(Buffer.from(await arq.arrayBuffer()));
}

// ---------------- Validação ----------------
export function texto(v, max = 300) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}
export function dataIso(v) {
  const s = String(v || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : s;
}
export function hojeSantarem() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santarem' }).format(new Date());
}
/** Número em formato brasileiro ou com ponto decimal. null = vazio, NaN = inválido. */
export function numero(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  let t = String(v).trim().replace(/[R$\s]/g, '');
  // "1.234,56" ou "150,5" → vírgula é o decimal; "150.50" → ponto é o decimal.
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (!/^\d+\.\d{1,2}$/.test(t)) t = t.replace(/\./g, '');
  const n = t === '' ? NaN : Number(t);
  return Number.isFinite(n) ? n : NaN;
}
export function placaLimpa(v) {
  return texto(v, 20).toUpperCase().replace(/[^A-Z0-9-]/g, '');
}
export function listaEmails(v) {
  return String(v || '').split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
}
/** Está na lista da variável de ambiente? Lista vazia = todos podem. */
export function permitido(variavel, email) {
  const lista = listaEmails(process.env[variavel]);
  return lista.length === 0 || lista.includes(String(email || '').toLowerCase());
}

// ---------------- Formatação ----------------
export const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
export const moedaBr = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const dataBr = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');

// ---------------- E-mail (Microsoft Graph, opcional) ----------------
let _msal = null;
async function tokenGraph() {
  const { SHAREPOINT_CLIENT_ID: id, SHAREPOINT_CLIENT_SECRET: seg, SHAREPOINT_TENANT_ID: ten } = process.env;
  if (!id || !seg || !ten) throw new Error('Credenciais do Azure não configuradas.');
  _msal ||= new ConfidentialClientApplication({ auth: { clientId: id, clientSecret: seg, authority: `https://login.microsoftonline.com/${ten}` } });
  const r = await _msal.acquireTokenByClientCredential({ scopes: ['https://graph.microsoft.com/.default'] });
  return r.accessToken;
}

/**
 * Envia e-mail pela caixa FROTA_EMAIL_REMETENTE (o app do Azure precisa de
 * Mail.Send). Sem remetente ou sem destinatário, não faz nada.
 */
export async function enviarEmail({ para, assunto, html, tipo = 'outro' }) {
  const remetente = process.env.FROTA_EMAIL_REMETENTE;
  const destinos = (Array.isArray(para) ? para : listaEmails(para)).filter(Boolean);
  if (!remetente || !destinos.length) return false;
  try {
    const token = await tokenGraph();
    const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(remetente)}/sendMail`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          subject: assunto,
          body: { contentType: 'HTML', content: html },
          toRecipients: destinos.map((address) => ({ emailAddress: { address } })),
        },
        saveToSentItems: false,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`sendMail ${res.status}`);
    registrarEmail(tipo, assunto, destinos, true);
    return true;
  } catch (err) {
    registrarEmail(tipo, assunto, destinos, false, err?.message);
    throw err;
  }
}

// Guarda cada envio em frota_emails_log (para o card de e-mails dos Indicadores).
// Falha aqui nunca atrapalha o envio.
function registrarEmail(tipo, assunto, destinos, ok, erro = null) {
  sb('/rest/v1/frota_emails_log', {
    method: 'POST',
    body: { tipo, assunto: String(assunto || '').slice(0, 300), para: destinos.join(', ').slice(0, 1000), ok, erro: erro ? String(erro).slice(0, 300) : null },
  }).catch(() => {});
}

/** Tabela de rótulo/valor para o corpo dos e-mails. */
export function htmlEmail(titulo, linhas, link, textoLink) {
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#1d2433">
    <h2 style="color:#F7931E;margin:0 0 8px">${escHtml(titulo)}</h2>
    <table cellpadding="6" style="border-collapse:collapse">${linhas.map(([k, v]) =>
      `<tr><td style="color:#667;border-bottom:1px solid #eee">${escHtml(k)}</td><td style="border-bottom:1px solid #eee"><b>${escHtml(v)}</b></td></tr>`).join('')}</table>
    ${link ? `<p><a href="${escHtml(link)}">${escHtml(textoLink || 'Abrir na Central da Frota')}</a></p>` : ''}</div>`;
}
