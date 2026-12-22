// Identificação dos veículos na Central: TAG, placa, modelo e cor.
//
// A TAG (vehicles.equipment_id no Abast, ex.: CAM07, RET01) é o código que as
// pessoas veem, buscam e escolhem. A placa (vehicles.plate) continua sendo a
// chave gravada nas tabelas (frota_os.placa, frota_plano_itens.placa…), porque
// é ela que liga a Central ao abastecimento. Aqui fica a troca de uma pela outra.
//
// Tela: public/veiculo-id.js, que recebe a lista de GET /api/frota/veiculos-id.

import { sb, placaLimpa } from './frotaComum.js';

const CACHE_MS = 60 * 1000;
let cache = null;
let cacheEm = 0;

/** Código para comparar: sem espaço, traço nem acento trocado. */
const chave = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const semAcento = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Texto do cadastro, com "N/A", "-" e afins contando como vazio. */
const limpo = (v) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  return /^(n\/?a|-+|null|none|n[ãa]o informad[oa])$/i.test(t) ? '' : t;
};

/** Monta a lista de identificação a partir das linhas de vehicles. */
export function montarIdentificacao(linhas) {
  const lista = (linhas || []).filter((v) => v.plate).map((v) => ({
    placa: placaLimpa(v.plate),
    placaCadastro: String(v.plate).trim(),
    tag: limpo(v.equipment_id).toUpperCase(),
    modelo: [limpo(v.brand), limpo(v.model)].filter(Boolean).join(' '),
    cor: limpo(v.color).toUpperCase(),
    ativo: String(v.status || '').toLowerCase() !== 'inativo',
  }));
  // Só vale para TAG em uso: duas iguais não servem para escolher o veículo.
  const usos = {};
  for (const v of lista) if (v.tag && v.ativo) usos[chave(semAcento(v.tag))] = (usos[chave(semAcento(v.tag))] || 0) + 1;
  for (const v of lista) v.tagRepetida = !!v.tag && usos[chave(semAcento(v.tag))] > 1;
  return lista;
}

/** Índice para achar o veículo pela placa ou pela TAG. */
export function indexar(lista) {
  const porPlaca = new Map();
  const porTag = new Map();
  for (const v of lista) {
    porPlaca.set(chave(v.placaCadastro), v);
    porPlaca.set(chave(semAcento(v.placaCadastro)), v);
    if (v.tag && v.ativo) {
      const k = chave(semAcento(v.tag));
      porTag.set(k, [...(porTag.get(k) || []), v]);
    }
  }
  return { lista, porPlaca, porTag };
}

export async function carregarIdentificacao() {
  if (cache && Date.now() - cacheEm < CACHE_MS) return cache;
  cache = indexar(montarIdentificacao(
    await sb('/rest/v1/vehicles?select=plate,equipment_id,brand,model,color,status&order=plate.asc&limit=5000'),
  ));
  cacheEm = Date.now();
  return cache;
}

/** Placa do que foi digitado: aceita placa ou TAG. Devolve { placa } ou { erro }. */
export function resolver(indice, digitado) {
  const placa = placaLimpa(digitado);
  if (!placa) return { placa: '' };
  const k = chave(semAcento(digitado));
  const v = indice.porPlaca.get(k) || indice.porPlaca.get(chave(digitado));
  if (v) return { placa: v.placa };
  const comTag = indice.porTag.get(k) || [];
  if (comTag.length > 1) return { placa, erro: `A TAG ${comTag[0].tag} está em mais de um veículo (${comTag.map((x) => x.placaCadastro).join(', ')}). Informe a placa.` };
  return { placa: comTag[0]?.placa || placa };
}

/** Igual a resolver(), já com o banco; se o cadastro não responder, vale o que foi digitado. */
export async function placaDe(digitado) {
  try { return resolver(await carregarIdentificacao(), digitado); }
  catch (err) {
    console.warn('[veiculo-id] cadastro indisponível:', err?.message || err);
    return { placa: placaLimpa(digitado) };
  }
}

/** "CAM07 · SHF6D51" (ou só a placa quando não há TAG ou é a mesma). */
export function nomeCurto(v, placa = '') {
  if (!v) return placa;
  return v.tag && chave(v.tag) !== chave(v.placaCadastro) ? `${v.tag} · ${v.placaCadastro}` : v.placaCadastro;
}

/** Identificação de um veículo para e-mails e folhas. Nunca falha: sem cadastro, fica só a placa. */
export async function identificar(placa) {
  let v = null;
  try { v = (await carregarIdentificacao()).porPlaca.get(chave(placa)) || null; }
  catch (err) { console.warn('[veiculo-id] cadastro indisponível:', err?.message || err); }
  return {
    placa, tag: v?.tag || '', placaCadastro: v?.placaCadastro || placa, modelo: v?.modelo || '', cor: v?.cor || '',
    curto: nomeCurto(v, placa),
    linhas: [['TAG', v?.tag || 'sem TAG'], ['Placa', v?.placaCadastro || placa], ['Modelo', v?.modelo || '—'], ['Cor', v?.cor || 'não informada']],
  };
}

export function registrarVeiculoId(r, autenticar) {
  r.get('/veiculos-id', autenticar, async (req, res) => {
    try {
      const { lista } = await carregarIdentificacao();
      res.set('Cache-Control', 'no-store');
      res.json({ veiculos: lista });
    } catch (err) {
      console.error('[veiculo-id] lista:', err?.message || err);
      res.status(err?.status || 502).json({ erro: 'Falha ao carregar a identificação dos veículos.' });
    }
  });
}
