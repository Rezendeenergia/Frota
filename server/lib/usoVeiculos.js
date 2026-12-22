// Uso dos veículos: quem pegou, quando devolveu, KM e fotos dos 4 lados.
// Vale para caminhão, caminhonete e carro (máquina fica só com a checagem).
//
// O colaborador lê o QR code do veículo, o mesmo da checagem diária, sem login:
//   • Pegar: matrícula + selfie + KM + 4 fotos. O primeiro do dia marca também
//     os itens da checagem diária, que é gravada junto (as mesmas fotos valem
//     para as duas coisas).
//   • Devolver: matrícula + KM + 4 fotos.
//   • Quem fica dias com o veículo mantém o uso aberto e só faz a checagem a
//     cada início de dia (POST /checagem-publica/:token, em checagemDiaria.js).
//   • Alguém pegou e o anterior não devolveu: o uso anterior fecha sozinho como
//     "nao_devolvido" e o setor de frota vê o aviso até marcar como visto.
//
// Pegar e devolver são gravados por funções do banco (frota_uso_pegar e
// frota_uso_devolver), tudo ou nada: dois celulares ao mesmo tempo não deixam o
// veículo com duas pessoas. O KM vira leitura do plano (frota_leituras).
//
// Banco: frota_usos (database/016_frota_usos.sql). Tela: public/uso-veiculos.js.

import express from 'express';
import crypto from 'node:crypto';
import { sb, sbTodos, q, texto, hojeSantarem, placaLimpa, dataIso, enviarArquivo } from './frotaComum.js';
import { ehSolicitante, exigir } from './acessos.js';
import {
  SEM_TABELA, erroUso, falha, usaKm, qrPorToken, limiteIp, categoriaDaPlaca, itensDaMaquina, kmAtual, usoAberto,
  checagensDeHoje, mesmaMatricula, validarChecagem, subirFotos, carregarMaquinas,
} from './checagemDiaria.js';

const FUSO = '-03:00'; // Santarém não tem horário de verão
const MAX_LINHAS = 1000;
const CAMPOS = 'id,placa,situacao,matricula,retirado_em,km_inicial,obs_inicio,checagem_id,devolvido_em,devolvido_por,km_final,obs_fim,proximo_uso_id,aviso_visto_por,aviso_visto_em';

/** KM que pede confirmação: menor que o último ou um salto grande demais. */
export function kmEstranho(km, referencia) {
  if (referencia === null || referencia === undefined) return null;
  const ref = Number(referencia).toLocaleString('pt-BR');
  if (km < referencia) return `O KM informado é menor que o último (${ref} km).`;
  if (km > referencia + 3000) return `O KM informado está muito acima do último (${ref} km).`;
  return null;
}
function conferirKm(corpo, km, referencia) {
  const aviso = corpo.confirma_km === true ? null : kmEstranho(km, referencia);
  if (aviso) throw Object.assign(erroUso(aviso, 409), { extra: { confirmarKm: true } });
}

/** Contagens para o card dos Indicadores. null = falta o SQL 016. */
export async function resumoUsos() {
  try {
    const [abertos, avisos] = await Promise.all([
      sbTodos('/rest/v1/frota_usos?situacao=eq.aberto&select=id&order=id.asc'),
      sbTodos('/rest/v1/frota_usos?situacao=eq.nao_devolvido&aviso_visto_em=is.null&select=id&order=id.asc'),
    ]);
    return { emUso: abertos.length, naoDevolvidos: avisos.length };
  } catch (e) {
    if (SEM_TABELA.test(String(e?.message))) return null;
    throw e;
  }
}

/**
 * Filtro de período: usos que tocam o intervalo [de, ate]. Com hora, vale só
 * aquele momento (para descobrir quem estava com o veículo numa multa).
 */
export function filtroPeriodo({ de, ate, hora }) {
  const inicio = hora ? `${de}T${hora}:00${FUSO}` : `${de}T00:00:00${FUSO}`;
  // Pegou às 10h15min40s: a busca por 10h15 precisa achar, então o minuto vai até o fim.
  const fim = hora ? `${de}T${hora}:59${FUSO}` : `${ate}T23:59:59${FUSO}`;
  return `retirado_em=lte.${q(fim)}&or=(devolvido_em.is.null,devolvido_em.gte.${q(inicio)})`;
}

const ladosDe = (fotos) => (fotos || []).map((f) => f.lado);

export function registrarUsos(r, autenticar) {
  const jsonFotos = express.json({ limit: '25mb' });
  const gestor = exigir(ehSolicitante, 'Só o setor de frota pode fazer isso.');

  // ---------- Celular (sem login, pelo código do QR) ----------
  async function abrir(req) {
    if (!limiteIp(req)) throw erroUso('Muitos envios seguidos. Tente de novo mais tarde.', 429);
    const qr = await qrPorToken(req.params.token);
    if (!qr) throw erroUso('QR code inválido ou desativado. Avise o setor de frota.', 404);
    const categoria = await categoriaDaPlaca(qr.placa);
    if (!usaKm(categoria)) throw erroUso('As máquinas têm só a checagem diária.');
    const uso = await usoAberto(qr.placa);
    if (uso === undefined) throw erroUso('O uso dos veículos ainda não foi ativado no banco. Avise o setor de frota.', 503);
    return { placa: qr.placa, categoria, uso, hoje: hojeSantarem() };
  }
  const pastaNova = (placa, hoje) => `uso/${placa}/${hoje}-${crypto.randomBytes(4).toString('hex')}`;
  const chamar = (funcao, p) => sb(`/rest/v1/rpc/${funcao}`, { method: 'POST', body: { p } });

  r.post('/checagem-publica/:token/pegar', jsonFotos, async (req, res) => {
    try {
      const corpo = req.body || {};
      const { placa, categoria, uso, hoje } = await abrir(req);
      const comChecagem = Array.isArray(corpo.itens);
      if (!comChecagem && !(await checagensDeHoje(placa, hoje)).length) {
        throw erroUso('Falta a checagem de hoje deste veículo. Leia o QR code de novo.', 409);
      }
      const { erros, dados } = validarChecagem(corpo, comChecagem ? await itensDaMaquina(placa, categoria) : [], categoria);
      if (erros.length) throw erroUso(erros.slice(0, 3).join(' '));
      if (uso && mesmaMatricula(uso.matricula, dados.matricula)) {
        throw erroUso('Este veículo já está com você. Leia o QR code de novo para devolver ou fazer a checagem de hoje.', 409);
      }
      // O celular manda o uso que estava aberto quando a tela abriu (null = ninguém).
      const visto = Number(corpo.uso_visto) || null;
      const mudou = () => erroUso('Outra pessoa pegou ou devolveu este veículo enquanto você preenchia. Leia o QR code de novo.', 409);
      if ((uso?.id ?? null) !== visto) throw mudou();
      conferirKm(corpo, dados.km, await kmAtual(placa));
      const fotos = await subirFotos(pastaNova(placa, hoje), dados);
      const problemas = fotos.itens.filter((i) => i.ok === false).length;
      const salvo = await chamar('frota_uso_pegar', {
        placa, uso_visto: visto, data: hoje, matricula: dados.matricula, km: dados.km, obs: dados.obs,
        foto_operador: fotos.fotoOperador, foto_operador_tipo: fotos.fotoOperadorTipo, fotos: fotos.fotosLados,
        checagem: comChecagem ? { categoria, operador: dados.operador, itens: fotos.itens, problemas, situacao: problemas ? 'problema' : 'ok' } : null,
      });
      if (salvo?.mudou) throw mudou();
      res.status(201).json({ ok: true, id: salvo?.id, problemas, fechouAnterior: !!salvo?.fechou_anterior });
    } catch (err) { falha(res, err, 'registrar que você pegou o veículo'); }
  });

  r.post('/checagem-publica/:token/devolver', jsonFotos, async (req, res) => {
    try {
      const corpo = req.body || {};
      const { placa, categoria, uso, hoje } = await abrir(req);
      const jaFechado = () => erroUso('Este uso já foi fechado: o veículo já foi devolvido ou outra pessoa pegou. Leia o QR code de novo para conferir.', 409);
      if (!uso || uso.id !== Number(corpo.uso_id)) throw jaFechado();
      const { erros, dados } = validarChecagem(corpo, [], categoria, { selfie: false });
      if (erros.length) throw erroUso(erros.slice(0, 3).join(' '));
      conferirKm(corpo, dados.km, uso.km_inicial);
      const fotos = await subirFotos(pastaNova(placa, hoje), { ...dados, fotoOperador: null });
      const salvo = await chamar('frota_uso_devolver', {
        uso_id: uso.id, placa, data: hoje, matricula: dados.matricula, km: dados.km, fotos: fotos.fotosLados, obs: dados.obs,
      });
      if (!salvo?.id) throw jaFechado();
      res.json({ ok: true, id: salvo.id, rodou: dados.km - uso.km_inicial });
    } catch (err) { falha(res, err, 'registrar a devolução'); }
  });

  // ---------- Central (com login) ----------

  // Situação de agora: cada veículo, com quem está, e as devoluções esquecidas.
  r.get('/usos/agora', autenticar, async (req, res) => {
    try {
      const hoje = hojeSantarem();
      const [todos, abertos, avisos, checagens] = await Promise.all([
        carregarMaquinas(),
        sbTodos(`/rest/v1/frota_usos?situacao=eq.aberto&select=${CAMPOS}&order=id.asc`),
        sbTodos(`/rest/v1/frota_usos?situacao=eq.nao_devolvido&aviso_visto_em=is.null&select=${CAMPOS}&order=devolvido_em.desc,id.desc`),
        sbTodos(`/rest/v1/frota_checagens?data=eq.${hoje}&select=placa&order=id.asc`),
      ]);
      const checados = new Set(checagens.map((c) => c.placa));
      const porPlaca = new Map(abertos.map((u) => [u.placa, u]));
      const veiculos = todos.filter((v) => usaKm(v.categoria)).map((v) => ({ ...v, uso: porPlaca.get(v.placa) || null, checagemHoje: checados.has(v.placa) }));
      // Uso aberto de veículo que saiu da lista (inativado, tipo trocado) continua visível.
      for (const u of abertos) {
        if (!veiculos.some((v) => v.placa === u.placa)) veiculos.push({ placa: u.placa, modelo: '', setor: '', categoria: null, uso: u, checagemHoje: checados.has(u.placa) });
      }
      const matriculaDe = await matriculas(avisos.map((a) => a.proximo_uso_id));
      res.set('Cache-Control', 'no-store');
      res.json({ hoje, veiculos, avisos: avisos.map((a) => ({ ...a, proximaMatricula: matriculaDe.get(a.proximo_uso_id) || null })), podeGerir: ehSolicitante(req.usuario.email) });
    } catch (err) { falha(res, err, 'carregar o uso dos veículos'); }
  });

  async function matriculas(ids) {
    const lista = [...new Set(ids.filter(Boolean))];
    const mapa = new Map();
    for (let i = 0; i < lista.length; i += 200) {
      for (const u of (await sb(`/rest/v1/frota_usos?id=in.(${lista.slice(i, i + 200).join(',')})&select=id,matricula`)) || []) mapa.set(u.id, u.matricula);
    }
    return mapa;
  }

  // Histórico: por período, veículo, matrícula e, se quiser, hora exata.
  r.get('/usos', autenticar, async (req, res) => {
    try {
      const hoje = hojeSantarem();
      const de = dataIso(req.query.de) || hoje;
      const hora = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(req.query.hora || '')) ? String(req.query.hora) : '';
      const ate = dataIso(req.query.ate) || de;
      const placa = placaLimpa(req.query.placa);
      const matricula = texto(req.query.matricula, 20).replace(/[^0-9A-Za-z.-]/g, '');
      const filtros = [filtroPeriodo({ de, ate, hora })];
      if (placa) filtros.push(`placa=eq.${q(placa)}`);
      if (matricula) filtros.push(`matricula=ilike.${q(`*${matricula.replace(/^0+/, '')}`)}`);
      const linhas = (await sb(`/rest/v1/frota_usos?${filtros.join('&')}&select=${CAMPOS}&order=retirado_em.desc,id.desc&limit=${MAX_LINHAS}`)) || [];
      const usos = matricula ? linhas.filter((u) => mesmaMatricula(u.matricula, matricula)) : linhas;
      res.set('Cache-Control', 'no-store');
      res.json({ usos, cortado: linhas.length === MAX_LINHAS, podeGerir: ehSolicitante(req.usuario.email) });
    } catch (err) { falha(res, err, 'carregar o histórico de uso'); }
  });

  const idDe = (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw erroUso('Uso não encontrado.', 404);
    return id;
  };
  const buscar = async (filtro, campos = '*') => ((await sb(`/rest/v1/frota_usos?${filtro}&select=${campos}&limit=1`)) || [])[0] || null;

  // Um uso, com as fotos para comparar: entrega anterior, ao pegar e ao devolver.
  r.get('/usos/:id', autenticar, async (req, res) => {
    try {
      const u = await buscar(`id=eq.${idDe(req)}`);
      if (!u) throw erroUso('Uso não encontrado.', 404);
      const [anterior, proximo] = await Promise.all([
        buscar(`placa=eq.${q(u.placa)}&id=lt.${u.id}&situacao=eq.devolvido&order=id.desc`, 'id,matricula,devolvido_em,fotos_fim'),
        u.proximo_uso_id ? buscar(`id=eq.${u.proximo_uso_id}`, 'id,matricula,retirado_em,fotos_inicio') : null,
      ]);
      const momentos = [];
      if (anterior?.fotos_fim?.length) momentos.push({ titulo: 'Última devolução antes', quem: anterior.matricula, em: anterior.devolvido_em, uso: anterior.id, momento: 'fim', lados: ladosDe(anterior.fotos_fim) });
      momentos.push({ titulo: 'Ao pegar', quem: u.matricula, em: u.retirado_em, uso: u.id, momento: 'inicio', lados: ladosDe(u.fotos_inicio) });
      if (u.situacao === 'devolvido') momentos.push({ titulo: 'Ao devolver', quem: u.devolvido_por, em: u.devolvido_em, uso: u.id, momento: 'fim', lados: ladosDe(u.fotos_fim) });
      if (proximo) momentos.push({ titulo: 'Quando a próxima pessoa pegou', quem: proximo.matricula, em: proximo.retirado_em, uso: proximo.id, momento: 'inicio', lados: ladosDe(proximo.fotos_inicio) });
      const { fotos_inicio: _i, fotos_fim: _f, foto_operador: selfie, foto_operador_tipo: _t, ...dados } = u;
      res.json({ uso: { ...dados, temSelfie: !!selfie }, momentos });
    } catch (err) { falha(res, err, 'abrir o uso'); }
  });

  r.get('/usos/:id/foto/:momento/:lado', autenticar, async (req, res) => {
    try {
      const coluna = { inicio: 'fotos_inicio', fim: 'fotos_fim' }[req.params.momento];
      const u = coluna ? await buscar(`id=eq.${idDe(req)}`, `placa,${coluna}`) : null;
      const f = (u?.[coluna] || []).find((x) => x.lado === req.params.lado);
      if (!f?.foto) throw erroUso('Foto não encontrada.', 404);
      await enviarArquivo(res, f.foto, f.foto_tipo, `uso-${u.placa}-${req.params.momento}-${f.lado}`);
    } catch (err) { falha(res, err, 'abrir a foto'); }
  });

  r.get('/usos/:id/foto-colaborador', autenticar, async (req, res) => {
    try {
      const u = await buscar(`id=eq.${idDe(req)}`, 'matricula,foto_operador,foto_operador_tipo');
      if (!u?.foto_operador) throw erroUso('Foto não encontrada.', 404);
      await enviarArquivo(res, u.foto_operador, u.foto_operador_tipo, `colaborador-${u.matricula}`);
    } catch (err) { falha(res, err, 'abrir a foto'); }
  });

  // O setor de frota viu a devolução esquecida.
  r.post('/usos/:id/visto', autenticar, gestor, async (req, res) => {
    try {
      await sb(`/rest/v1/frota_usos?id=eq.${idDe(req)}&situacao=eq.nao_devolvido`, {
        method: 'PATCH', body: { aviso_visto_por: req.usuario.email, aviso_visto_em: new Date().toISOString() },
      });
      res.json({ ok: true });
    } catch (err) { falha(res, err, 'marcar como visto'); }
  });
}
