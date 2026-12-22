// Aba "Veículos": cadastro completo da frota.
//
// Base: tabela "vehicles" do sistema de abastecimento (Abast).
// Complemento: frota_veiculos (documentos, CRLV, licenciamento, valor NF/FIPE,
// localidade) e frota_localidades_hist (database/007_frota_veiculos.sql).
// Contrato de locação: Custos Fixos (locacaoCustosFixos.js).
//
// O complemento é ligado ao veículo do Abast pelo código: placa sem traço
// ou, quando não bate, pelo código do equipamento. O que existe só no
// complemento aparece como "não está no cadastro do abastecimento".
//
// Importação: a tela envia o index.html do site antigo da frota; o servidor
// lê os dados (ROWS) e os CRLVs em PDF (DOCS) e grava no complemento e na
// pasta privada "frota-docs". Nada desse arquivo vai para o repositório.

import express from 'express';
import {
  sb, sbTodos, q, texto, dataIso, numero, hojeSantarem, subirArquivo, enviarArquivo,
} from './frotaComum.js';
import { ehSolicitante, recusar } from './acessos.js';
import { carregarLocacao } from './locacaoCustosFixos.js';
import { montarIdentificacao, carregarIdentificacao } from './veiculoId.js';
import { carregarPlano } from './planoManutencao.js';

const BUCKET_DOCS = 'frota-docs';
const DIAS_LOC_DESATUALIZADA = 30;
const DIAS_AVISO_LIC = 30;

export const codigoDe = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const podeEditar = ehSolicitante;

/** Nome do PDF baixado: CRLV-<TAG>-<placa>, só com letras, números e traço. */
export function nomeArquivoCrlv(tag, codigo) {
  const limpo = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const partes = [limpo(tag), limpo(codigo)].filter(Boolean);
  // TAG igual à placa (ou que já traz a placa) não precisa repetir.
  if (partes.length === 2 && partes[0].includes(partes[1])) partes.pop();
  return ['CRLV', ...partes].join('-');
}

function diasAte(iso, hoje) {
  if (!iso) return null;
  return Math.round((Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`) - Date.parse(`${hoje}T12:00:00Z`)) / 86400000);
}

/** Situação do licenciamento: atrasado, vence em até 30 dias, em dia ou a confirmar. */
export function situacaoLicenciamento(vence, hoje) {
  if (!vence) return { lic: 'a_confirmar', licDias: null };
  const d = diasAte(vence, hoje);
  if (d < 0) return { lic: 'atrasado', licDias: d };
  if (d <= DIAS_AVISO_LIC) return { lic: 'vence_logo', licDias: d };
  return { lic: 'em_dia', licDias: d };
}

/** Pendências de cadastro de um item já montado. */
export function pendenciasDe(v, hoje) {
  const p = [];
  const temPlaca = /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(v.placa || '');
  if (!v.noAbast) p.push('Não está no cadastro do abastecimento');
  if (v.noAbast && v.categoria !== 'BOMBONA') {
    if (!v.tag) p.push('Sem TAG');
    else if (v.tagRepetida) p.push(`TAG ${v.tag} repetida em outro veículo`);
    if (!v.cor) p.push('Sem cor');
  }
  if (!v.noComplemento) p.push('Sem documentos cadastrados');
  if (temPlaca) {
    if (v.noComplemento && !v.renavam) p.push('Sem RENAVAM');
    if (v.noComplemento && !v.chassi) p.push('Sem chassi');
    if (v.noComplemento && !v.temCrlv) p.push('Sem CRLV em PDF');
    if (v.lic === 'atrasado') p.push('Licenciamento atrasado');
  }
  if (v.situacaoDoc) p.push(`Documento: ${v.situacaoDoc}`);
  if (!v.setor) p.push('Sem setor');
  if (!v.localidade) p.push('Sem localidade');
  else if (v.localidadeDias != null && v.localidadeDias > DIAS_LOC_DESATUALIZADA) p.push(`Localidade sem atualizar há ${v.localidadeDias} dias`);
  if (v.propriedade === 'PRÓPRIO' && v.valorNfFipe == null) p.push('Próprio sem valor NF/FIPE');
  if (v.propriedade === 'LOCADO' && v.contrato === null && temPlaca) p.push('Locado sem contrato no Custos Fixos');
  return p;
}

/**
 * Junta Abast + complemento + contratos.
 * veiculos: linhas de vehicles; comp: linhas de frota_veiculos;
 * contratos: Map placa → contrato (ou null se o Custos Fixos não está ligado);
 * osAbertas: Map placa → quantidade.
 */
export function montarFrota(veiculos, comp, contratos, osAbertas, hoje = hojeSantarem()) {
  const porCodigo = new Map(comp.map((c) => [c.codigo, c]));
  const porEquip = new Map(comp.filter((c) => c.equipamento).map((c) => [codigoDe(c.equipamento), c]));
  const ident = new Map(montarIdentificacao(veiculos).map((v) => [v.placaCadastro, v]));
  const usados = new Set();
  const itens = [];

  const montar = (a, c) => {
    const placa = a ? codigoDe(a.plate) : (c.placa ? codigoDe(c.placa) : '');
    const codigo = c?.codigo || codigoDe(a?.plate);
    const ownership = String(a?.ownership || '').toUpperCase();
    const propriedade = c?.propriedade || (ownership === 'LOCADO' ? 'LOCADO' : ownership === 'PROPRIO' ? 'PRÓPRIO' : null);
    const contrato = contratos ? (contratos.get(placa) || null) : undefined;
    const locDias = c?.localidade_em ? -diasAte(String(c.localidade_em).slice(0, 10), hoje) : null;
    const id = a ? ident.get(String(a.plate || '').trim()) : null;
    const v = {
      codigo,
      tag: id?.tag || null,
      tagRepetida: !!id?.tagRepetida,
      placa: placa || null,
      equipamento: a?.equipment_id || c?.equipamento || null,
      categoria: a?.type || c?.categoria || null,
      marca: a?.brand || null,
      modelo: a?.model || c?.descricao || null,
      ano: a?.year || c?.ano_fabricacao || null,
      anoModelo: c?.ano_modelo || null,
      cor: id?.cor || null,
      combustivel: a?.fuel_type || null,
      tanque: a?.tank_capacity ?? null,
      setor: a?.sector || null,
      km: a?.km ?? null,
      rastreador: a?.tracker || null,
      statusAbast: a?.status || null,
      propriedade,
      locadora: contrato?.locadora || a?.lessor || null,
      valorLocacao: contrato ? contrato.valorMensal : null,
      contrato: contratos ? (contrato ? { locadora: contrato.locadora, valor: contrato.valorMensal, inicio: contrato.dataInicio, fim: contrato.dataFim, situacao: contrato.situacao, diaVencimento: contrato.diaVencimento } : null) : undefined,
      valorNfFipe: c?.valor_nf_fipe != null ? Number(c.valor_nf_fipe) : null,
      renavam: c?.renavam || null,
      chassi: c?.chassi || null,
      uf: c?.uf || null,
      nomeCrlv: c?.nome_crlv || null,
      situacaoDoc: c?.situacao_doc || null,
      crlvConferido: !!c?.crlv_conferido,
      crlvExercicio: c?.crlv_exercicio || null,
      crlvEmissao: c?.crlv_emissao || null,
      licenciamentoVence: c?.licenciamento_vence || null,
      temCrlv: !!c?.crlv_path,
      localidade: nulo(c?.localidade) || nulo(a?.location),
      localidadeEm: c?.localidade_em || null,
      localidadePor: c?.localidade_por || null,
      localidadeDias: locDias,
      obs: c?.obs || null,
      osAbertas: osAbertas.get(placa) || 0,
      noAbast: !!a,
      noComplemento: !!c,
      ...situacaoLicenciamento(c?.licenciamento_vence, hoje),
    };
    v.pendencias = pendenciasDe(v, hoje);
    return v;
  };

  for (const a of veiculos) {
    if (String(a.status || '').toLowerCase() === 'inativo') continue;
    if (/^TESTE$/i.test(String(a.plate || ''))) continue;
    const c = porCodigo.get(codigoDe(a.plate)) || (a.equipment_id ? porEquip.get(codigoDe(a.equipment_id)) : null) || null;
    if (c) usados.add(c.codigo);
    itens.push(montar(a, c));
  }
  for (const c of comp) if (!usados.has(c.codigo)) itens.push(montar(null, c));
  return itens.sort((x, y) => String(x.categoria || '').localeCompare(String(y.categoria || ''), 'pt-BR') || String(x.codigo).localeCompare(String(y.codigo)));
}

// ---------------- Importação do site antigo ----------------

/** Lê `const NOME = <json>` de dentro do HTML do site antigo. */
export function lerConstJson(html, nome) {
  const m = new RegExp(`const\\s+${nome}\\s*=\\s*`).exec(html);
  if (!m) return null;
  // Acha o fim do valor contando colchetes/chaves fora de strings.
  let i = m.index + m[0].length;
  const ini = i;
  let prof = 0, str = false, esc = false;
  for (; i < html.length; i++) {
    const ch = html[i];
    if (str) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') str = false; continue; }
    if (ch === '"') str = true;
    else if (ch === '[' || ch === '{') prof++;
    else if (ch === ']' || ch === '}') { prof--; if (prof === 0) { i++; break; } }
  }
  return JSON.parse(html.slice(ini, i));
}

const dataBrIso = (v) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(v || '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : dataIso(v);
};
const inteiroOuNull = (v) => { const n = numero(v); return n === null || Number.isNaN(n) ? null : Math.round(n); };
const nulo = (v) => { const t = texto(v, 300); return t && !/^(n[ãa]o informado|none|null)$/i.test(t) ? t : null; };

/** Converte as linhas do site antigo em linhas de frota_veiculos. */
export function linhasDoSite(rows, docs, hoje = hojeSantarem()) {
  const anoAtual = Number(hoje.slice(0, 4));
  const out = new Map();
  for (const r of rows) {
    const placa = codigoDe(r.PLACA);
    const equipamento = nulo(r.EQUIPAMENTO);
    const codigo = placa || codigoDe(equipamento);
    if (!codigo) continue;
    const exercicio = inteiroOuNull(r.CRLV_EX);
    // Regra do site antigo: licenciamento do ano em curso ainda não pago → vence V26; senão o próximo (V27).
    const vence = exercicio ? (exercicio < anoAtual ? dataIso(r.V26) : dataIso(r.V27)) : null;
    const prop = String(r.PROPRIEDADE || '').toUpperCase();
    out.set(codigo, {
      codigo,
      equipamento,
      placa: placa || null,
      categoria: nulo(r.TIPO),
      descricao: [nulo(r.MARCA), nulo(r.MODELO)].filter(Boolean).join(' ') || null,
      propriedade: prop.startsWith('PR') ? 'PRÓPRIO' : prop.startsWith('LOC') ? 'LOCADO' : null,
      renavam: nulo(r.RENAVAM),
      chassi: nulo(r.CHASSI),
      ano_fabricacao: inteiroOuNull(r.ANO),
      ano_modelo: inteiroOuNull(r.ANOMOD),
      uf: nulo(r.UF),
      nome_crlv: nulo(r.NOMECRLV),
      situacao_doc: nulo(r.DOCSIT),
      crlv_conferido: /conferido/i.test(String(r.CRLVOK || '')),
      crlv_exercicio: exercicio,
      crlv_emissao: dataBrIso(r.CRLV_EMI),
      licenciamento_vence: vence,
      valor_nf_fipe: (() => { const n = numero(r.VNF); return n === null || Number.isNaN(n) ? null : n; })(),
      localidade: nulo(r.LOCALIDADE),
      obs: nulo(r.OBS),
      origem: 'site antigo da frota',
      _pdf: docs?.[placa] || docs?.[codigo] || null,
    });
  }
  return [...out.values()];
}

// ---------------- Rotas ----------------

export async function carregarFrota() {
  const hoje = hojeSantarem();
  const [veiculos, comp, loc, os] = await Promise.all([
    sb('/rest/v1/vehicles?select=plate,equipment_id,brand,model,type,sector,year,color,fuel_type,tank_capacity,location,ownership,lessor,tracker,status,km&limit=5000'),
    sbTodos('/rest/v1/frota_veiculos?select=*&order=codigo.asc'),
    carregarLocacao().catch(() => null),
    sb('/rest/v1/frota_os?select=placa&status=in.(cotacao,pagamento,execucao)&limit=5000').catch(() => []),
  ]);
  const contratos = loc && !loc.erro ? new Map(loc.veiculos.map((v) => [v.placa, v])) : null;
  const osAbertas = new Map();
  for (const o of os || []) osAbertas.set(codigoDe(o.placa), (osAbertas.get(codigoDe(o.placa)) || 0) + 1);
  return { hoje, itens: montarFrota(veiculos || [], comp, contratos, osAbertas, hoje), custosFixos: !!contratos };
}

function falha(res, err, contexto) {
  if (err?.uso) return res.status(err.status || 400).json({ erro: err.message });
  console.error(`[veiculos] ${contexto}:`, err?.message || err);
  res.status(err?.status === 503 ? 503 : 502).json({ erro: err?.status === 503 ? err.message : `Falha ao ${contexto}. Tente de novo.` });
}
const erroUso = (msg, status = 400) => Object.assign(new Error(msg), { status, uso: true });

export function registrarVeiculos(r, autenticar) {
  const json = express.json({ limit: '200kb' });

  r.get('/veiculos', autenticar, async (req, res) => {
    try {
      const dados = await carregarFrota();
      res.set('Cache-Control', 'no-store');
      res.json({ ...dados, podeEditar: podeEditar(req.usuario.email) });
    } catch (err) { falha(res, err, 'carregar a frota'); }
  });

  // Ficha: item + histórico de localidade + OS + plano + últimos abastecimentos.
  r.get('/veiculos/:codigo', autenticar, async (req, res) => {
    try {
      const codigo = codigoDe(req.params.codigo);
      const { hoje, itens } = await carregarFrota();
      const item = itens.find((v) => v.codigo === codigo || v.placa === codigo);
      if (!item) throw erroUso('Veículo não encontrado.', 404);
      const placa = item.placa || item.codigo;
      const [hist, os, plano, abast] = await Promise.all([
        item.noComplemento ? sb(`/rest/v1/frota_localidades_hist?codigo=eq.${q(item.codigo)}&select=localidade,em,por,obs&order=em.desc&limit=30`).catch(() => []) : [],
        sb(`/rest/v1/frota_os?placa=eq.${q(placa)}&select=id,numero,tipo,descricao,status,data_entrada,valor_aprovado,data_conclusao&order=data_entrada.desc,id.desc&limit=20`).catch(() => []),
        carregarPlano({ placa }).then((p) => p.itens.map((i) => ({ id: i.id, servico: i.servico, situacao: i.situacao, previsto: i.previsto }))).catch(() => []),
        item.noAbast ? sb(`/rest/v1/requests?plate=eq.${q(placa)}&select=date,created_at,gas_station,fuel_type,liters,real_value,km,status&order=created_at.desc&limit=8`).catch(() => []) : [],
      ]);
      res.set('Cache-Control', 'no-store');
      res.json({ hoje, item, historicoLocalidade: hist || [], os: os || [], plano, abastecimentos: abast || [], podeEditar: podeEditar(req.usuario.email) });
    } catch (err) { falha(res, err, 'abrir a ficha'); }
  });

  // ?baixar=1 baixa o PDF com a TAG e a placa no nome (para imprimir e deixar no veículo).
  r.get('/veiculos/:codigo/crlv', autenticar, async (req, res) => {
    try {
      const codigo = codigoDe(req.params.codigo);
      const [c] = (await sb(`/rest/v1/frota_veiculos?codigo=eq.${q(codigo)}&select=crlv_path`)) || [];
      if (!c?.crlv_path) return res.status(404).json({ erro: 'Este veículo não tem CRLV anexado.' });
      const baixar = req.query.baixar === '1';
      // Sem a TAG o download continua, só com a placa no nome.
      const tag = baixar ? await carregarIdentificacao().then((i) => i.porPlaca.get(codigo)?.tag).catch(() => null) : null;
      await enviarArquivo(res, c.crlv_path, 'application/pdf', baixar ? nomeArquivoCrlv(tag, codigo) : `crlv-${codigo}`, BUCKET_DOCS, { baixar });
    } catch (err) { falha(res, err, 'abrir o CRLV'); }
  });

  // Atualizar localidade: qualquer pessoa logada (quem está no campo sabe onde o veículo está).
  r.post('/veiculos/:codigo/localidade', autenticar, json, async (req, res) => {
    try {
      const codigo = codigoDe(req.params.codigo);
      const localidade = texto(req.body?.localidade, 80).toUpperCase();
      const obs = texto(req.body?.obs, 300) || null;
      if (!codigo) throw erroUso('Veículo inválido.');
      if (!localidade) throw erroUso('Informe a localidade.');
      const agora = new Date().toISOString();
      const email = req.usuario.email;
      const placa = /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(codigo) ? codigo : null;
      await sb('/rest/v1/frota_veiculos?on_conflict=codigo', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: [{ codigo, ...(placa ? { placa } : {}), localidade, localidade_em: agora, localidade_por: email, atualizado_em: agora, atualizado_por: email }],
      });
      await sb('/rest/v1/frota_localidades_hist', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: [{ codigo, localidade, por: email, obs }] });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'salvar a localidade'); }
  });

  // Editar documentos e valor (setor de frota).
  r.post('/veiculos/:codigo/editar', autenticar, json, async (req, res) => {
    try {
      if (!podeEditar(req.usuario.email)) return recusar(res, 'Só o setor de frota pode editar o cadastro.');
      const codigo = codigoDe(req.params.codigo);
      if (!codigo) throw erroUso('Veículo inválido.');
      const b = req.body || {};
      const erros = [];
      const dados = { codigo };
      const txt = (k, campo, max = 120) => { if (k in b) dados[campo] = texto(b[k], max) || null; };
      txt('renavam', 'renavam', 20); txt('chassi', 'chassi', 30); txt('uf', 'uf', 2); txt('nomeCrlv', 'nome_crlv', 120);
      txt('situacaoDoc', 'situacao_doc', 120); txt('obs', 'obs', 500);
      if ('renavam' in b && dados.renavam && !/^\d{9,11}$/.test(dados.renavam)) erros.push('RENAVAM deve ter de 9 a 11 números.');
      if ('chassi' in b && dados.chassi) dados.chassi = dados.chassi.toUpperCase();
      if ('uf' in b && dados.uf) dados.uf = dados.uf.toUpperCase();
      for (const [k, campo] of [['anoModelo', 'ano_modelo'], ['crlvExercicio', 'crlv_exercicio']]) {
        if (!(k in b)) continue;
        const n = numero(b[k]);
        if (n === null) dados[campo] = null;
        else if (Number.isNaN(n) || n < 1950 || n > 2100) erros.push('Ano inválido.');
        else dados[campo] = Math.round(n);
      }
      for (const [k, campo] of [['licenciamentoVence', 'licenciamento_vence'], ['crlvEmissao', 'crlv_emissao']]) {
        if (!(k in b)) continue;
        if (!b[k]) dados[campo] = null;
        else if (!dataIso(b[k])) erros.push('Data inválida.');
        else dados[campo] = dataIso(b[k]);
      }
      if ('valorNfFipe' in b) {
        const n = numero(b.valorNfFipe);
        if (n === null) dados.valor_nf_fipe = null;
        else if (Number.isNaN(n) || n < 0 || n > 100_000_000) erros.push('Valor NF/FIPE inválido.');
        else dados.valor_nf_fipe = n;
      }
      if ('crlvConferido' in b) dados.crlv_conferido = !!b.crlvConferido;
      if (erros.length) return res.status(400).json({ erro: erros.join(' '), erros });
      dados.atualizado_em = new Date().toISOString();
      dados.atualizado_por = req.usuario.email;
      await sb('/rest/v1/frota_veiculos?on_conflict=codigo', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: [dados],
      });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'salvar o cadastro'); }
  });

  // Anexar/trocar o CRLV (PDF ou foto), em base64.
  r.post('/veiculos/:codigo/crlv', autenticar, express.json({ limit: '15mb' }), async (req, res) => {
    try {
      if (!podeEditar(req.usuario.email)) return recusar(res, 'Só o setor de frota pode anexar o CRLV.');
      const codigo = codigoDe(req.params.codigo);
      const tipo = String(req.body?.tipo || '').toLowerCase();
      if (tipo !== 'application/pdf') throw erroUso('O CRLV precisa ser PDF.');
      const bytes = Buffer.from(String(req.body?.base64 || ''), 'base64');
      if (!bytes.length) throw erroUso('Arquivo vazio.');
      if (bytes.length > 10 * 1024 * 1024) throw erroUso('Arquivo maior que 10 MB.');
      const caminho = `crlv/${codigo}.pdf`;
      await subirArquivo(caminho, new Uint8Array(bytes), 'application/pdf', { bucket: BUCKET_DOCS, substituir: true });
      await sb('/rest/v1/frota_veiculos?on_conflict=codigo', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: [{ codigo, crlv_path: caminho, atualizado_em: new Date().toISOString(), atualizado_por: req.usuario.email }],
      });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'anexar o CRLV'); }
  });

  // Importação do site antigo (corpo = o index.html inteiro).
  r.post('/veiculos/importar-site', autenticar, express.text({ type: '*/*', limit: '25mb' }), async (req, res) => {
    try {
      if (!podeEditar(req.usuario.email)) return recusar(res, 'Só o setor de frota pode importar.');
      const html = String(req.body || '');
      let rows, docs;
      try { rows = lerConstJson(html, 'ROWS'); docs = lerConstJson(html, 'DOCS') || {}; }
      catch { throw erroUso('Não consegui ler os dados deste arquivo. Envie o index.html do site da frota.'); }
      if (!Array.isArray(rows) || !rows.length) throw erroUso('O arquivo não tem a lista de veículos do site da frota.');
      const linhas = linhasDoSite(rows, docs);
      const existentes = new Map(((await sbTodos('/rest/v1/frota_veiculos?select=codigo,localidade,localidade_em&order=codigo.asc')) || []).map((c) => [c.codigo, c]));
      const email = req.usuario.email;
      const agora = new Date().toISOString();
      let crlvs = 0;
      const falhasPdf = [];
      for (const l of linhas) {
        if (l._pdf) {
          try {
            const caminho = `crlv/${l.codigo}.pdf`;
            await subirArquivo(caminho, new Uint8Array(Buffer.from(l._pdf, 'base64')), 'application/pdf', { bucket: BUCKET_DOCS, substituir: true });
            l.crlv_path = caminho;
            crlvs++;
          } catch (e) { falhasPdf.push(l.codigo); console.warn('[veiculos] CRLV', l.codigo, e?.message || e); }
        }
        delete l._pdf;
        // Localidade já atualizada na Central não é sobrescrita pelo arquivo.
        const ex = existentes.get(l.codigo);
        if (ex?.localidade_em) delete l.localidade;
        else if (l.localidade) { l.localidade_em = agora; l.localidade_por = `${email} (importação)`; }
        l.atualizado_em = agora;
        l.atualizado_por = email;
      }
      // Grava em lotes iguais (o PostgREST exige as mesmas colunas em todas as linhas do lote).
      const grupos = new Map();
      for (const l of linhas) { const k = Object.keys(l).sort().join(','); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(l); }
      for (const lote of grupos.values()) {
        await sb('/rest/v1/frota_veiculos?on_conflict=codigo', {
          method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: lote,
        });
      }
      const novasLoc = linhas.filter((l) => l.localidade_em === agora).map((l) => ({ codigo: l.codigo, localidade: l.localidade, por: `${email} (importação)`, obs: 'Importado do site antigo da frota' }));
      if (novasLoc.length) await sb('/rest/v1/frota_localidades_hist', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: novasLoc });
      console.log(`[veiculos] importação: ${linhas.length} itens, ${crlvs} CRLVs, por ${email}`);
      res.json({ itens: linhas.length, novos: linhas.filter((l) => !existentes.has(l.codigo)).length, crlvs, falhasPdf });
    } catch (err) { falha(res, err, 'importar o arquivo'); }
  });
}
