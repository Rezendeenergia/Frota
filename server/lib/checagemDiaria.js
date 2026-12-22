// Checagem diária das máquinas, caminhões, caminhonetes e carros (feita pelo
// colaborador no celular).
//
// Cada veículo tem um QR code colado na cabine (o código é ligado à placa, não à
// TAG: trocar a TAG não invalida o QR).
// Máquina: horímetro + itens. Caminhão, caminhonete e carro: KM + itens + 4
// fotos obrigatórias, uma de cada lado do veículo (SQL 015).
// O QR abre /checagem/<código>
// sem login: o colaborador informa a matrícula, tira uma foto do rosto (para
// a auditoria saber quem fez), informa o horímetro e marca cada item como OK
// ou Problema (com foto e observação). O horímetro vira uma leitura do plano
// de manutenção (frota_leituras), então a data das paradas se acerta sozinha.
//
// O setor de frota vê tudo na Central (sub-aba Plano → "Checagem diária"):
// quem fez, a hora, as fotos, as máquinas que ficaram sem checagem, e abre uma
// OS corretiva a partir de um problema.
//
// Banco: frota_checagem_qr e frota_checagens (database/011_frota_checagem_diaria.sql).
// Os itens vêm das checagens diárias do modelo de plano aplicado na máquina
// (frota_plano_modelo_itens.tipo = 'diaria'); sem modelo, usa a lista padrão.
//
// Caminhão, caminhonete e carro usam o mesmo QR para pegar e devolver o veículo
// (usoVeiculos.js, SQL 016); a checagem do dia vai junto com quem pega primeiro.

import express from 'express';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import {
  sb, q, texto, numero, hojeSantarem, placaLimpa, escHtml, dataBr,
  lerArquivoBase64, subirArquivo, enviarArquivo,
} from './frotaComum.js';
import { identificar } from './veiculoId.js';
import { ehSolicitante, exigir } from './acessos.js';
import { categoriaVeiculo } from './planoManutencao.js';

const podeGerir = ehSolicitante;
const DIA_MS = 86400000;
const somarDias = (iso, dias) => new Date(Date.parse(`${iso}T12:00:00Z`) + Math.round(dias) * DIA_MS).toISOString().slice(0, 10);
const dataOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);

/** Lista usada quando a máquina não tem modelo de plano com checagens diárias. */
export const CHECAGEM_PADRAO = [
  'Nível de óleo do motor - Verificar',
  'Nível do líquido de arrefecimento - Verificar',
  'Nível do óleo hidráulico - Verificar',
  'Vazamentos de óleo, água ou combustível - Inspecionar',
  'Separador de água do combustível - Drenar',
  'Filtro de ar (indicador de restrição) - Verificar',
  'Pneus ou esteiras - Inspecionar',
  'Lubrificação dos pinos e articulações - Verificar',
  'Painel, indicadores e alarmes - Testar',
  'Luzes, buzina e alarme de ré - Testar',
  'Cinto de segurança - Inspecionar',
  'Extintor - Verificar',
];

// Item que termina com "(se tiver)" aceita a resposta "Não tem".
export const SE_TIVER = '(se tiver)';
export const CHECAGEM_CAMINHAO = [
  'Óleo do motor - Verificar o nível',
  'Filtro de ar - Verificar',
  'Filtro racor - Drenar',
  `Óleo do Munck - Verificar o nível ${SE_TIVER}`,
  'Vidros - Verificar',
  'Pneus - Verificar',
  'Elétrica (luzes e buzina) - Verificar',
];
export const CHECAGEM_LEVE = [
  'Água do radiador - Verificar',
  'Óleo do motor - Verificar o nível',
  'Vidros - Verificar',
  'Pneus - Verificar',
  'Elétrica (luzes e buzina) - Verificar',
];
export const LADOS = [
  { id: 'frente', nome: 'Frente' }, { id: 'traseira', nome: 'Traseira' },
  { id: 'esquerda', nome: 'Lado esquerdo' }, { id: 'direita', nome: 'Lado direito' },
];
const LISTA_PADRAO = { maquina: CHECAGEM_PADRAO, caminhao: CHECAGEM_CAMINHAO, leve: CHECAGEM_LEVE };
export const NOME_CATEGORIA = { maquina: 'Máquina', caminhao: 'Caminhão', leve: 'Caminhonete / carro' };
export const usaKm = (cat) => cat === 'caminhao' || cat === 'leve';

// Tabela, coluna ou função que ainda não existe no banco.
export const SEM_TABELA = /PGRST20[245]|42P01|42883/;

export function erroUso(msg, status = 400) { return Object.assign(new Error(msg), { status, uso: true }); }
export function falha(res, err, contexto) {
  if (err?.uso) return res.status(err.status || 400).json({ erro: err.message, ...(err.extra || {}) });
  const msg = String(err?.message || err);
  if (/frota_uso/.test(msg) && SEM_TABELA.test(msg)) {
    return res.status(503).json({ erro: 'O uso dos veículos ainda não foi ativado no banco (falta aplicar o database/016_frota_usos.sql).' });
  }
  if (/fotos_lados|categoria|'km'|"km"/.test(msg)) {
    return res.status(503).json({ erro: 'Falta atualizar o banco para a checagem de caminhões e carros (database/015_frota_checagem_veiculos.sql). Avise o setor de frota.' });
  }
  if (/matricula|foto_operador|PGRST204/.test(msg)) {
    return res.status(503).json({ erro: 'Falta atualizar o banco para guardar a matrícula e a foto (database/012_frota_checagem_matricula.sql). Avise o setor de frota.' });
  }
  if (/frota_checagem|PGRST205|42P01/.test(msg)) {
    return res.status(503).json({ erro: 'A checagem diária ainda não foi ativada no banco (falta aplicar o database/011_frota_checagem_diaria.sql).' });
  }
  console.error(`[checagem] erro ao ${contexto}:`, msg);
  return res.status(500).json({ erro: `Não foi possível ${contexto}.` });
}

const novoToken = () => crypto.randomBytes(9).toString('base64url');
/**
 * Categoria da checagem: maquina, caminhao ou leve (caminhonete e carro).
 * Fora: bombona, embarcação, moto, quadriciclo, motosserra e cadastro de teste.
 */
export function categoriaChecagem(v) {
  if (!v?.plate || String(v.status || '').toLowerCase() === 'inativo') return null;
  const tipo = String(v.type || '').toUpperCase();
  const tudo = `${v.plate} ${v.equipment_id || ''} ${v.brand || ''} ${v.model || ''}`.toUpperCase();
  if (tipo === 'BOMBONA' || /\bTESTE\b/.test(tudo)) return null;
  const cat = categoriaVeiculo(v);
  if (cat === 'maquina' || cat === 'caminhao') return cat;
  if (cat !== 'leve' || ['MOTO', 'QUADRICICLO'].includes(tipo) || /MOTO|QUADRICICLO/.test(tudo)) return null;
  return 'leve';
}

/** Veículos ativos que fazem checagem diária, com a categoria de cada um. */
export async function carregarMaquinas() {
  const vs = (await sb('/rest/v1/vehicles?select=plate,equipment_id,model,brand,sector,status,type&limit=2000')) || [];
  return vs.map((v) => ({ v, categoria: categoriaChecagem(v) })).filter((x) => x.categoria)
    .map(({ v, categoria }) => ({ placa: placaLimpa(v.plate), modelo: [v.brand, v.model].filter(Boolean).join(' '), setor: v.sector || '', categoria }))
    .sort((a, b) => a.placa.localeCompare(b.placa));
}

export async function categoriaDaPlaca(placa) {
  const [v] = (await sb(`/rest/v1/vehicles?plate=eq.${q(placa)}&select=plate,equipment_id,model,brand,status,type&limit=1`).catch(() => [])) || [];
  return (v && categoriaChecagem({ ...v, status: 'ativo' })) || 'maquina';
}

/** Itens da checagem: diárias do(s) modelo(s) aplicado(s) no veículo, ou a lista da categoria. */
export async function itensDaMaquina(placa, categoria = 'maquina') {
  try {
    const usados = (await sb(`/rest/v1/frota_plano_itens?placa=eq.${q(placa)}&modelo_id=not.is.null&ativo=is.true&select=modelo_id&limit=1000`)) || [];
    const ids = [...new Set(usados.map((u) => u.modelo_id))];
    if (ids.length) {
      const mi = (await sb(`/rest/v1/frota_plano_modelo_itens?modelo_id=in.(${ids.join(',')})&tipo=eq.diaria&select=servico&order=ordem.asc,id.asc`)) || [];
      const lista = [...new Set(mi.map((x) => texto(x.servico, 200)).filter(Boolean))];
      if (lista.length) return lista;
    }
  } catch (e) {
    console.warn('[checagem] itens do modelo indisponíveis:', e?.message || e);
  }
  return LISTA_PADRAO[categoria] || CHECAGEM_PADRAO;
}

/** Horímetro atual pelas leituras (para o celular avisar digitação estranha). */
async function horimetroAtual(placa) {
  const [l] = (await sb(`/rest/v1/frota_leituras?placa=eq.${q(placa)}&horimetro=not.is.null&select=horimetro,data&order=data.desc,id.desc&limit=1`).catch(() => [])) || [];
  const [rq] = (await sb(`/rest/v1/requests?plate=eq.${q(placa)}&horimetre=not.is.null&select=horimetre&order=created_at.desc&limit=1`).catch(() => [])) || [];
  const vals = [Number(l?.horimetro), Number(rq?.horimetre)].filter((n) => Number.isFinite(n) && n > 0);
  return l ? Number(l.horimetro) : vals.length ? Math.max(...vals) : null;
}

/** KM atual pelas leituras e pelo abastecimento (para o celular avisar digitação estranha). */
export async function kmAtual(placa) {
  const [l] = (await sb(`/rest/v1/frota_leituras?placa=eq.${q(placa)}&km=not.is.null&select=km&order=data.desc,id.desc&limit=1`).catch(() => [])) || [];
  if (l) return Number(l.km);
  const [rq] = (await sb(`/rest/v1/requests?plate=eq.${q(placa)}&km=not.is.null&select=km&order=created_at.desc&limit=1`).catch(() => [])) || [];
  const n = Number(rq?.km);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Uso aberto do veículo: o registro, null (ninguém está com ele) ou undefined (falta o SQL 016). */
export async function usoAberto(placa) {
  try {
    const [u] = (await sb(`/rest/v1/frota_usos?placa=eq.${q(placa)}&situacao=eq.aberto&select=id,matricula,retirado_em,km_inicial&limit=1`)) || [];
    return u || null;
  } catch (e) {
    if (SEM_TABELA.test(String(e?.message))) return undefined;
    throw e;
  }
}
/** "0123" e "123" são a mesma matrícula. */
export const mesmaMatricula = (a, b) => {
  const n = (v) => String(v ?? '').trim().toUpperCase().replace(/^0+/, '');
  return n(a) === n(b);
};

/** Já tem checagem hoje? */
export async function checagensDeHoje(placa, hoje) {
  return (await sb(`/rest/v1/frota_checagens?placa=eq.${q(placa)}&data=eq.${hoje}&select=operador,feito_em,problemas&order=feito_em.asc`)) || [];
}

/** Valida o envio do celular. `selfie: false` só na devolução do veículo. */
export function validarChecagem(c, itensEsperados, categoria = 'maquina', { selfie = true } = {}) {
  const erros = [];
  const matricula = texto(c.matricula, 20).replace(/[^0-9A-Za-z.-]/g, '');
  if (!matricula) erros.push('Informe sua matrícula.');
  if (selfie && (!c.foto_operador || !c.foto_operador.base64)) erros.push('Tire a sua foto.');
  const km = usaKm(categoria);
  const h = km ? null : numero(c.horimetro);
  if (!km && (h === null || Number.isNaN(h) || h < 0 || h > 1_000_000)) erros.push('Informe o horímetro (só números).');
  const kmLido = km ? numero(String(c.km ?? '').replace(/\./g, '')) : null;
  if (km && (kmLido === null || Number.isNaN(kmLido) || kmLido < 0 || kmLido > 10_000_000)) erros.push('Informe o KM (só números).');
  const lados = [];
  if (km) {
    const recebidas = c.fotos_lados && typeof c.fotos_lados === 'object' ? c.fotos_lados : {};
    for (const l of LADOS) {
      const f = recebidas[l.id];
      if (!f || !f.base64) erros.push(`Tire a foto: ${l.nome.toLowerCase()} do veículo.`);
      else lados.push({ lado: l.id, ...f });
    }
  }
  const recebidos = Array.isArray(c.itens) ? c.itens : [];
  const porItem = new Map(recebidos.map((x) => [texto(x?.item, 200), x]));
  const itens = [];
  for (const item of itensEsperados) {
    const x = porItem.get(item);
    const naoTem = x?.na === true && item.endsWith(SE_TIVER);
    if (!naoTem && (!x || (x.ok !== true && x.ok !== false))) { erros.push(`Marque OK ou Problema em: ${item}`); continue; }
    if (naoTem) { itens.push({ item, ok: null, na: true, obs: null, foto: null }); continue; }
    itens.push({ item, ok: x.ok, obs: texto(x.obs, 500) || null, foto: x.foto && x.foto.base64 ? x.foto : null });
  }
  if (itens.filter((i) => i.foto).length > 12) erros.push('Mande no máximo 12 fotos.');
  return { erros, dados: { matricula, operador: `Matrícula ${matricula}`, fotoOperador: c.foto_operador || null, horimetro: Number.isNaN(h) || h === null ? null : Math.round(h * 10) / 10,
    km: kmLido === null || Number.isNaN(kmLido) ? null : Math.round(kmLido), lados, itens, obs: texto(c.obs, 1000) || null } };
}

/** Sobe a selfie, as fotos dos itens e as dos lados. Devolve os caminhos para gravar. */
export async function subirFotos(pasta, dados) {
  const saida = { fotoOperador: null, fotoOperadorTipo: null, itens: [], fotosLados: [] };
  if (dados.fotoOperador?.base64) {
    const selfie = lerArquivoBase64(dados.fotoOperador.base64, dados.fotoOperador.tipo);
    if (selfie.erro || !String(selfie.tipo).startsWith('image/')) throw erroUso('A sua foto precisa ser uma imagem. Tire de novo.');
    saida.fotoOperador = `${pasta}/colaborador.${selfie.ext}`; saida.fotoOperadorTipo = selfie.tipo;
    await subirArquivo(saida.fotoOperador, selfie.bytes, selfie.tipo);
  }
  let n = 0;
  for (const it of dados.itens) {
    let foto = null; let fotoTipo = null;
    if (it.foto) {
      const arq = lerArquivoBase64(it.foto.base64, it.foto.tipo);
      if (arq.erro && arq.erro !== 'vazio') throw erroUso(`Foto de "${it.item}": ${arq.erro}`);
      if (!arq.erro) {
        n += 1;
        foto = `${pasta}/${n}.${arq.ext}`; fotoTipo = arq.tipo;
        await subirArquivo(foto, arq.bytes, arq.tipo);
      }
    }
    saida.itens.push({ item: it.item, ok: it.ok, ...(it.na ? { na: true } : {}), obs: it.obs, foto, foto_tipo: fotoTipo });
  }
  // As 4 fotos dos lados (caminhão, caminhonete e carro).
  for (const l of dados.lados) {
    const arq = lerArquivoBase64(l.base64, l.tipo);
    if (arq.erro || !String(arq.tipo).startsWith('image/')) throw erroUso(`Foto ${l.lado}: tire de novo.`);
    const foto = `${pasta}/lado-${l.lado}.${arq.ext}`;
    await subirArquivo(foto, arq.bytes, arq.tipo);
    saida.fotosLados.push({ lado: l.lado, foto, foto_tipo: arq.tipo });
  }
  return saida;
}

// Limite simples por IP para o endereço sem login. Folgado porque, na base, a
// frota toda sai pela manhã pela mesma internet (mesmo IP).
const ENVIOS_POR_HORA = 200;
const envios = new Map();
export function limiteIp(req) {
  const ip = req.ip || 'x'; const agora = Date.now();
  const lista = (envios.get(ip) || []).filter((t) => agora - t < 3600000);
  if (lista.length >= ENVIOS_POR_HORA) return false;
  lista.push(agora); envios.set(ip, lista);
  if (envios.size > 5000) envios.clear();
  return true;
}

export async function qrPorToken(token) {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(String(token || ''))) return null;
  const [qr] = (await sb(`/rest/v1/frota_checagem_qr?token=eq.${q(token)}&ativo=is.true&select=placa&limit=1`)) || [];
  return qr || null;
}

function urlBase(req) {
  return (process.env.FROTA_URL_PUBLICA || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

export function registrarChecagem(r, autenticar) {
  const json = express.json({ limit: '200kb' });
  const jsonFotos = express.json({ limit: '25mb' });
  const gestor = exigir(podeGerir, 'Só o setor de frota pode fazer isso.');

  // ---------- Celular (sem login, pelo código do QR) ----------
  r.get('/checagem-publica/:token', async (req, res) => {
    try {
      const qr = await qrPorToken(req.params.token);
      if (!qr) throw erroUso('QR code inválido ou desativado. Avise o setor de frota.', 404);
      const hoje = hojeSantarem();
      const veic = await identificar(qr.placa);
      const categoria = await categoriaDaPlaca(qr.placa);
      const [itens, atual, feitas, uso] = await Promise.all([
        itensDaMaquina(qr.placa, categoria),
        usaKm(categoria) ? kmAtual(qr.placa) : horimetroAtual(qr.placa),
        checagensDeHoje(qr.placa, hoje),
        usaKm(categoria) ? usoAberto(qr.placa) : undefined,
      ]);
      res.json({ placa: veic.placaCadastro, tag: veic.tag, modelo: veic.modelo, cor: veic.cor, hoje, itens,
        categoria, nomeCategoria: NOME_CATEGORIA[categoria], medida: usaKm(categoria) ? 'km' : 'horas',
        horimetroAtual: usaKm(categoria) ? null : atual, kmAtual: usaKm(categoria) ? atual : null,
        lados: usaKm(categoria) ? LADOS : [], seTiver: SE_TIVER, feitasHoje: feitas,
        usoAtivo: uso !== undefined,
        uso: uso ? { id: uso.id, matricula: uso.matricula, desde: uso.retirado_em, km: uso.km_inicial } : null });
    } catch (err) { falha(res, err, 'abrir a checagem'); }
  });

  r.post('/checagem-publica/:token', jsonFotos, async (req, res) => {
    try {
      if (!limiteIp(req)) throw erroUso('Muitos envios seguidos. Tente de novo mais tarde.', 429);
      const qr = await qrPorToken(req.params.token);
      if (!qr) throw erroUso('QR code inválido ou desativado. Avise o setor de frota.', 404);
      const categoria = await categoriaDaPlaca(qr.placa);
      const esperados = await itensDaMaquina(qr.placa, categoria);
      const { erros, dados } = validarChecagem(req.body || {}, esperados, categoria);
      if (erros.length) throw erroUso(erros.slice(0, 3).join(' '));
      const emUso = usaKm(categoria) ? await usoAberto(qr.placa) : null;
      if (emUso && !mesmaMatricula(emUso.matricula, dados.matricula)) {
        throw erroUso(`O veículo está com a matrícula ${emUso.matricula}. Se agora ele vai ficar com você, leia o QR de novo e toque em "Pegar o veículo".`, 409);
      }
      const hoje = hojeSantarem();
      const pasta = `checagem/${qr.placa}/${hoje}-${crypto.randomBytes(4).toString('hex')}`;
      const { fotoOperador, fotoOperadorTipo, itens, fotosLados } = await subirFotos(pasta, dados);
      const problemas = itens.filter((i) => i.ok === false).length;
      const [salva] = await sb('/rest/v1/frota_checagens?select=id', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: { placa: qr.placa, data: hoje, horimetro: dados.horimetro, operador: dados.operador, matricula: dados.matricula,
          foto_operador: fotoOperador, foto_operador_tipo: fotoOperadorTipo, itens, problemas, obs: dados.obs, situacao: problemas ? 'problema' : 'ok',
          ...(usaKm(categoria) ? { km: dados.km, categoria, fotos_lados: fotosLados } : {}) },
      });
      // O horímetro (ou o KM) informado alimenta o plano de manutenção.
      await sb('/rest/v1/frota_leituras', {
        method: 'POST', body: { placa: qr.placa, data: hoje, horimetro: dados.horimetro, km: dados.km, por: texto(`Checagem diária: ${dados.operador}`, 120) },
      }).catch((e) => console.warn('[checagem] leitura não gravada:', e?.message || e));
      res.status(201).json({ ok: true, id: salva?.id, problemas });
    } catch (err) { falha(res, err, 'salvar a checagem'); }
  });

  // ---------- Central (com login) ----------

  // Checagens de um dia (todas as máquinas) ou o histórico de uma máquina.
  r.get('/checagem', autenticar, async (req, res) => {
    try {
      const hoje = hojeSantarem();
      const placa = placaLimpa(req.query.placa);
      const data = dataOk(req.query.data) || hoje;
      const filtro = placa ? `placa=eq.${q(placa)}&data=gte.${somarDias(hoje, -90)}` : `data=eq.${data}`;
      const [maquinas, checagens, qrs] = await Promise.all([
        carregarMaquinas(),
        sb(`/rest/v1/frota_checagens?${filtro}&select=*&order=feito_em.desc&limit=2000`),
        sb('/rest/v1/frota_checagem_qr?select=placa,ativo&limit=2000').catch(() => []),
      ]);
      const comQr = new Set((qrs || []).filter((x) => x.ativo).map((x) => x.placa));
      res.json({
        hoje, data, placa: placa || null,
        maquinas: maquinas.map((m) => ({ ...m, qr: comQr.has(m.placa) })),
        checagens: (checagens || []).map((c) => ({ ...c, foto_operador: !!c.foto_operador, fotos_lados: (c.fotos_lados || []).map((f) => f.lado), itens: (c.itens || []).map((i, n) => ({ ...i, foto: i.foto ? n : null })) })),
        podeGerir: podeGerir(req.usuario.email),
      });
    } catch (err) { falha(res, err, 'carregar as checagens'); }
  });

  // Resumo por dia (para o calendário).
  r.get('/checagem/resumo', autenticar, async (req, res) => {
    try {
      const hoje = hojeSantarem();
      const de = dataOk(req.query.de) || somarDias(hoje, -45);
      const ate = dataOk(req.query.ate) || hoje;
      const [maquinas, linhas] = await Promise.all([
        carregarMaquinas(),
        sb(`/rest/v1/frota_checagens?data=gte.${de}&data=lte.${ate}&select=data,placa,situacao&order=data.asc,id.asc&limit=20000`),
      ]);
      const dias = {};
      for (const l of linhas || []) {
        const d = (dias[l.data] ||= { data: l.data, placas: new Set(), problemas: new Set() });
        d.placas.add(l.placa);
        if (l.situacao === 'problema') d.problemas.add(l.placa);
      }
      // problemas = máquinas com problema ainda em aberto naquele dia
      res.json({ hoje, maquinas: maquinas.length, dias: Object.values(dias).map((d) => ({ data: d.data, feitas: d.placas.size, problemas: d.problemas.size })) });
    } catch (err) { falha(res, err, 'carregar o resumo das checagens'); }
  });

  r.get('/checagem/:id/foto/:n', autenticar, async (req, res) => {
    try {
      const id = Number(req.params.id); const n = Number(req.params.n);
      if (!(id > 0) || !(n >= 0)) throw erroUso('Foto não encontrada.', 404);
      const [c] = (await sb(`/rest/v1/frota_checagens?id=eq.${id}&select=placa,itens&limit=1`)) || [];
      const it = c?.itens?.[n];
      if (!it?.foto) throw erroUso('Foto não encontrada.', 404);
      await enviarArquivo(res, it.foto, it.foto_tipo, `checagem-${c.placa}-${n + 1}`);
    } catch (err) { falha(res, err, 'abrir a foto'); }
  });

  r.get('/checagem/:id/lado/:lado', autenticar, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!(id > 0)) throw erroUso('Foto não encontrada.', 404);
      const [c] = (await sb(`/rest/v1/frota_checagens?id=eq.${id}&select=placa,fotos_lados&limit=1`)) || [];
      const f = (c?.fotos_lados || []).find((x) => x.lado === req.params.lado);
      if (!f?.foto) throw erroUso('Foto não encontrada.', 404);
      await enviarArquivo(res, f.foto, f.foto_tipo, `checagem-${c.placa}-${f.lado}`);
    } catch (err) { falha(res, err, 'abrir a foto'); }
  });

  r.get('/checagem/:id/foto-colaborador', autenticar, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!(id > 0)) throw erroUso('Foto não encontrada.', 404);
      const [c] = (await sb(`/rest/v1/frota_checagens?id=eq.${id}&select=placa,matricula,foto_operador,foto_operador_tipo&limit=1`)) || [];
      if (!c?.foto_operador) throw erroUso('Foto não encontrada.', 404);
      await enviarArquivo(res, c.foto_operador, c.foto_operador_tipo, `colaborador-${c.matricula || c.placa}`);
    } catch (err) { falha(res, err, 'abrir a foto'); }
  });

  // Problema resolvido sem OS (ex.: completou o óleo na hora).
  r.post('/checagem/:id/tratar', autenticar, gestor, json, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!(id > 0)) throw erroUso('Checagem não encontrada.', 404);
      await sb(`/rest/v1/frota_checagens?id=eq.${id}`, {
        method: 'PATCH',
        body: { situacao: 'tratado', tratado_por: req.usuario.email, tratado_em: new Date().toISOString(), tratado_obs: texto(req.body?.obs, 500) || null },
      });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'marcar como tratado'); }
  });

  // OS corretiva com os itens que deram problema.
  r.post('/checagem/:id/os', autenticar, gestor, async (req, res) => {
    try {
      const id = Number(req.params.id);
      const [c] = (await sb(`/rest/v1/frota_checagens?id=eq.${id}&select=*&limit=1`)) || [];
      if (!c) throw erroUso('Checagem não encontrada.', 404);
      if (c.os_id) throw erroUso('Essa checagem já tem OS.');
      const problemas = (c.itens || []).filter((i) => i.ok === false);
      if (!problemas.length) throw erroUso('Essa checagem não tem problema marcado.');
      const [veic] = (await sb(`/rest/v1/vehicles?plate=eq.${q(c.placa)}&select=sector&limit=1`)) || [];
      const lista = problemas.map((p) => (p.obs ? `${p.item} (${p.obs})` : p.item)).join('; ');
      const [os] = await sb('/rest/v1/frota_os?select=id,numero', {
        method: 'POST', headers: { Prefer: 'return=representation' },
        body: {
          placa: c.placa, tipo: 'corretiva',
          descricao: texto(`Problema na checagem diária de ${dataBr(c.data)} (${c.operador}): ${lista}`, 2000),
          data_entrada: hojeSantarem(), horimetro: c.horimetro ?? null, ...(c.km != null ? { km: c.km } : {}),
          centro_custo: veic?.sector || null, criado_por: req.usuario.email,
        },
      });
      await Promise.all([
        sb('/rest/v1/frota_os_historico', { method: 'POST', body: { os_id: os.id, por: req.usuario.email, acao: 'Abriu a OS pela checagem diária', detalhe: `${problemas.length} problema(s)` } }),
        sb('/rest/v1/frota_os_checklist', {
          method: 'POST',
          body: problemas.map((p, i) => ({ os_id: os.id, item: texto(p.item, 200), grupo: 'Problemas da checagem diária', ordem: i + 1, obs: p.obs || null })),
        }).catch((e) => console.warn('[checagem] checklist da OS não gravado:', e?.message || e)),
        sb(`/rest/v1/frota_checagens?id=eq.${id}`, {
          method: 'PATCH', body: { os_id: os.id, situacao: 'tratado', tratado_por: req.usuario.email, tratado_em: new Date().toISOString(), tratado_obs: `Aberta a ${os.numero}` },
        }),
      ]);
      res.status(201).json({ os });
    } catch (err) { falha(res, err, 'abrir a OS corretiva'); }
  });

  // QR codes: lista das máquinas com e sem QR.
  r.get('/checagem/qr', autenticar, async (req, res) => {
    try {
      const [maquinas, qrs] = await Promise.all([carregarMaquinas(), sb('/rest/v1/frota_checagem_qr?select=placa,token,ativo&limit=2000')]);
      const porPlaca = Object.fromEntries((qrs || []).map((x) => [x.placa, x]));
      const base = urlBase(req);
      res.json({
        maquinas: maquinas.map((m) => {
          const x = porPlaca[m.placa];
          return { ...m, link: x?.ativo ? `${base}/checagem/${x.token}` : null };
        }),
        podeGerir: podeGerir(req.usuario.email),
      });
    } catch (err) { falha(res, err, 'carregar os QR codes'); }
  });

  // Cria o QR das máquinas que ainda não têm (ou de uma placa só).
  r.post('/checagem/qr/gerar', autenticar, gestor, json, async (req, res) => {
    try {
      const [maquinas, qrs] = await Promise.all([carregarMaquinas(), sb('/rest/v1/frota_checagem_qr?select=placa&limit=2000')]);
      const tem = new Set((qrs || []).map((x) => x.placa));
      const placa = placaLimpa(req.body?.placa);
      const alvo = placa ? [placa] : maquinas.map((m) => m.placa);
      const novos = alvo.filter((p) => !tem.has(p)).map((p) => ({ placa: p, token: novoToken(), criado_por: req.usuario.email }));
      if (novos.length) await sb('/rest/v1/frota_checagem_qr', { method: 'POST', body: novos });
      res.json({ ok: true, criados: novos.length });
    } catch (err) { falha(res, err, 'gerar os QR codes'); }
  });

  // Troca o código de uma máquina (o QR antigo para de funcionar).
  r.post('/checagem/qr/:placa/trocar', autenticar, gestor, async (req, res) => {
    try {
      const placa = placaLimpa(req.params.placa);
      if (!placa) throw erroUso('Placa inválida.');
      await sb('/rest/v1/frota_checagem_qr?on_conflict=placa', {
        method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' },
        body: { placa, token: novoToken(), ativo: true, criado_por: req.usuario.email, criado_em: new Date().toISOString() },
      });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'trocar o QR code'); }
  });

  // Folha para imprimir e colar na cabine.
  r.get('/checagem/qr/folha', autenticar, async (req, res) => {
    try {
      const pedidas = new Set(String(req.query.placas || '').split(',').map(placaLimpa).filter(Boolean));
      const [maquinas, qrs] = await Promise.all([carregarMaquinas(), sb('/rest/v1/frota_checagem_qr?select=placa,token&ativo=is.true&limit=2000')]);
      const tok = Object.fromEntries((qrs || []).map((x) => [x.placa, x.token]));
      const base = urlBase(req);
      const lista = maquinas.filter((m) => tok[m.placa] && (!pedidas.size || pedidas.has(m.placa)));
      const cartoes = await Promise.all(lista.map(async (m) => {
        const svg = await QRCode.toString(`${base}/checagem/${tok[m.placa]}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        const v = await identificar(m.placa);
        return `<div class="c"><div class="t">${usaKm(m.categoria) ? 'PEGAR · DEVOLVER · CHECAGEM' : 'CHECAGEM DIÁRIA'}</div><div class="p">${escHtml(v.tag || v.placaCadastro)}</div><div class="m">${escHtml([v.tag && v.tag !== v.placaCadastro ? v.placaCadastro : '', v.modelo, v.cor].filter(Boolean).join(' · '))}</div>${svg}<div class="i">${usaKm(m.categoria) ? 'Aponte a câmera do celular ao pegar e ao devolver o veículo. Tenha em mãos a matrícula e o KM do painel.' : 'Aponte a câmera do celular, informe o horímetro e marque cada item antes de começar a trabalhar.'}</div></div>`;
      }));
      res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>QR codes da checagem diária</title>
<style>body{font-family:Arial,sans-serif;margin:16px;color:#1d2433}h1{font-size:18px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.c{border:2px solid #F7931E;border-radius:10px;padding:12px;text-align:center;break-inside:avoid}.t{font-size:11px;letter-spacing:1px;color:#F7931E;font-weight:bold}
.p{font-size:26px;font-weight:bold}.m{font-size:12px;color:#556;min-height:16px}.c svg{width:180px;height:180px}.i{font-size:11px;color:#556}
@media print{.np{display:none}body{margin:0}}</style></head><body>
<div class="np"><h1>QR codes da checagem diária (${lista.length})</h1><p>Imprima e cole na cabine de cada veículo. <button onclick="print()">Imprimir</button></p></div>
<div class="g">${cartoes.join('') || '<p>Nenhum veículo com QR. Gere os QR codes na Central primeiro.</p>'}</div></body></html>`);
    } catch (err) { falha(res, err, 'montar a folha de QR codes'); }
  });
}
