'use strict';

// ------------------------------------------------------------------ //
// Identificação do veículo: TAG, placa, modelo e cor, igual em todas as telas.
//   veicHtml(placa)       TAG em destaque, placa, modelo e cor (tabelas e cartões)
//   veicTexto(placa)      o mesmo numa linha de texto (listas de escolha)
//   veicCurto(placa)      "CAM07 · SHF6D51" (títulos, calendário, perguntas)
//   veicBusca(placa)      texto para os filtros de busca
//   veicResolver(texto)   placa do que foi digitado (TAG ou placa)
//   veicOpcoes(placas)    opções de <datalist> pela TAG
// A placa continua sendo a chave gravada; a TAG é o que se vê e se escolhe.
// Dados: GET /api/frota/veiculos-id (server/lib/veiculoId.js).
// ------------------------------------------------------------------ //

const _vid = { porPlaca: new Map(), porTag: new Map() };

const _vidChave = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const _vidChaveTag = (v) => _vidChave(String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, ''));

function veicGuardar(lista) {
  _vid.porPlaca = new Map();
  _vid.porTag = new Map();
  for (const v of lista || []) {
    _vid.porPlaca.set(_vidChave(v.placaCadastro), v);
    _vid.porPlaca.set(_vidChaveTag(v.placaCadastro), v);
    if (v.tag && v.ativo) {
      const k = _vidChaveTag(v.tag);
      _vid.porTag.set(k, [...(_vid.porTag.get(k) || []), v]);
    }
  }
}

/** Carrega o cadastro. Se falhar, as telas seguem mostrando só a placa. */
async function veicCarregar() {
  _vidEstilo();
  try { veicGuardar((await api('/veiculos-id')).veiculos); }
  catch (err) { console.warn('[veiculos-id]', err?.message || err); }
}

const veicInfo = (placa) => _vid.porPlaca.get(_vidChave(placa)) || null;
const _vidTagIgual = (v) => _vidChave(v.tag) === _vidChave(v.placaCadastro);

// Cores do cadastro → bolinha ao lado do nome da cor.
const _VID_CORES = [
  [/^BRANC/, '#ffffff'], [/^PRET/, '#1b1b1b'], [/^PRATA/, '#c3c7cc'], [/^CINZA/, '#7d838b'], [/^VERMELH/, '#c62828'],
  [/^AMAREL/, '#f4b400'], [/^AZUL/, '#1e4fa3'], [/^VERDE/, '#2e7d32'], [/^LARANJA/, '#ef6c00'], [/^MARROM/, '#6d4c41'], [/^BEGE/, '#d8c7a0'],
];
function veicCorHtml(cor) {
  if (!cor) return '<span class="vid-falta">cor não informada</span>';
  const hex = (_VID_CORES.find(([re]) => re.test(cor)) || [])[1];
  return `<span class="vid-cor">${hex ? `<i style="background:${hex}"></i>` : ''}${esc(cor)}</span>`;
}

/** TAG, placa, modelo e cor. */
function veicHtml(placa) {
  const v = veicInfo(placa);
  if (!v) return `<span class="vid"><b class="vid-placa">${esc(placa || '—')}</b></span>`;
  const tag = v.tag ? `<b class="vid-tag">${esc(v.tag)}</b>` : '<span class="vid-falta">sem TAG</span>';
  return `<span class="vid">${tag}${v.tag && _vidTagIgual(v) ? '' : ` <span class="vid-placa">${esc(v.placaCadastro)}</span>`}
    <span class="vid-det">${v.modelo ? `${esc(v.modelo)} · ` : ''}${veicCorHtml(v.cor)}</span></span>`;
}

function veicCurto(placa) {
  const v = veicInfo(placa);
  if (!v) return String(placa || '');
  return v.tag && !_vidTagIgual(v) ? `${v.tag} · ${v.placaCadastro}` : v.placaCadastro;
}

/** Só o código principal: a TAG, ou a placa quando não há TAG (ou ela se repete). */
function veicCodigo(placa) {
  const v = veicInfo(placa);
  return v?.tag && !v.tagRepetida ? v.tag : (v?.placaCadastro || String(placa || ''));
}

function veicTexto(placa) {
  const v = veicInfo(placa);
  return v ? [veicCurto(placa), v.modelo, v.cor].filter(Boolean).join(' · ') : String(placa || '');
}

function veicBusca(placa) {
  const v = veicInfo(placa);
  return (v ? [placa, v.placaCadastro, v.tag, v.modelo, v.cor].join(' ') : String(placa || '')).toLowerCase();
}

/** O que foi digitado (TAG ou placa) → { placa, veiculo, erro }. */
function veicResolver(digitado) {
  const txt = String(digitado || '').trim().toUpperCase();
  if (!txt) return { placa: '', veiculo: null };
  const v = _vid.porPlaca.get(_vidChave(txt)) || _vid.porPlaca.get(_vidChaveTag(txt));
  if (v) return { placa: v.placa, veiculo: v };
  const comTag = _vid.porTag.get(_vidChaveTag(txt)) || [];
  if (comTag.length > 1) return { placa: txt, veiculo: null, erro: `A TAG ${comTag[0].tag} está em mais de um veículo (${comTag.map((x) => x.placaCadastro).join(', ')}). Informe a placa.` };
  return comTag[0] ? { placa: comTag[0].placa, veiculo: comTag[0] } : { placa: txt, veiculo: null };
}

/** <option> de um <datalist>: escolhe pela TAG e mostra placa, modelo e cor. */
function veicOpcoes(placas) {
  return placas.map((p) => ({ cod: veicCodigo(p), p })).sort((a, b) => a.cod.localeCompare(b.cod, 'pt-BR', { numeric: true }))
    .map(({ cod, p }) => `<option value="${esc(cod)}">${esc(veicTexto(p))}</option>`).join('');
}

function _vidEstilo() {
  if (document.getElementById('vidEstilo')) return;
  const st = document.createElement('style');
  st.id = 'vidEstilo';
  st.textContent = `
    .vid { display: inline-block; font-weight: 400; line-height: 1.35; }
    .vid-tag { font-family: var(--f-titulo); font-weight: 700; font-size: 1.05em; color: var(--texto); white-space: nowrap; }
    .vid-placa { white-space: nowrap; }
    .vid-tag + .vid-placa { color: var(--texto-2); }
    .vid-tag + .vid-placa, .vid-falta + .vid-placa { margin-left: .25rem; }
    .vid-det { display: block; font-size: .82em; color: var(--texto-2); }
    .vid-cor { white-space: nowrap; }
    .vid-cor i { display: inline-block; width: .7em; height: .7em; border-radius: 50%; border: 1px solid var(--linha-forte); margin-right: .3em; vertical-align: -.04em; }
    .vid-falta { font-size: .82em; font-style: italic; color: var(--texto-3); white-space: nowrap; }`;
  document.head.appendChild(st);
}
