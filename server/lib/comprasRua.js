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
import {
  sb, q, texto, dataIso, numero, hojeSantarem, enviarEmail, htmlEmail,
  moedaBr, dataBr, BUCKET, TIPOS_ARQUIVO, MAX_ARQUIVO,
} from './frotaComum.js';
import { identificar, placaDe } from './veiculoId.js';
import { recusar, temCargo } from './acessos.js';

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

export function validarCompra(c, hoje = hojeSantarem()) {
  const erros = [];
  const data = dataIso(c.data_compra);
  if (!data) erros.push('Informe a data da compra.');
  else if (data > hoje) erros.push('A data da compra não pode ser no futuro.');

  const placa = texto(c.placa, 20).toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!placa) erros.push('Escolha o veículo (TAG ou placa).');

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

const podeConferir = (email) => temCargo('solicitante', 'FROTA_CONFERENTES', email);

// ---------------- E-mail de aviso (opcional) ----------------
async function avisarPorEmail(reg, linkBase) {
  const veic = await identificar(reg.placa);
  const linhas = [
    ['Pedido de compra', reg.pedido_numero], ...veic.linhas, ['Data', dataBr(reg.data_compra)], ['Categoria', reg.categoria],
    ['O que foi comprado', reg.descricao], ['Fornecedor', reg.fornecedor + (reg.cidade ? ` (${reg.cidade})` : '')],
    ['Valor', moedaBr(reg.valor)], ['Pagamento', reg.forma_pagamento], ['KM', reg.km ?? '—'],
    ['Nota', reg.numero_nota || '—'], ['Lançado por', reg.criado_por_nome || reg.criado_por_email],
  ];
  await enviarEmail({
    para: process.env.FROTA_EMAIL_AVISO,
    assunto: `Compra na rua: ${veic.curto} · ${moedaBr(reg.valor)} · ${reg.fornecedor}`,
    tipo: 'compra_rua',
    html: htmlEmail(`Nova compra na rua — ${veic.curto}`, linhas, `${linkBase}/frota?aba=compras`, 'Abrir na Central da Frota para conferir'),
  });
}

// ---------------- Rotas ----------------
const CAMPOS = 'id,pedido_numero,criado_em,criado_por_email,criado_por_nome,data_compra,placa,categoria,km,fornecedor,cidade,descricao,valor,forma_pagamento,numero_nota,foto_tipo,status,conferido_por,conferido_em,obs_conferencia,os_numero';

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
      const veic = await placaDe(corpo.placa); // aceita a TAG no lugar da placa
      if (veic.erro) erros.push(veic.erro); else dados.placa = veic.placa;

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
      if (!podeConferir(req.usuario.email)) return recusar(res, 'Só o setor de frota pode conferir lançamentos.');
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
