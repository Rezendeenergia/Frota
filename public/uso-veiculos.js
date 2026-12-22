'use strict';

// ------------------------------------------------------------------ //
// Aba "Uso dos veículos" (/frota?aba=uso)
//   • Agora: quem está com cada caminhão, caminhonete e carro, e as
//     devoluções esquecidas (o uso fecha sozinho quando outra pessoa pega).
//   • Histórico: por período, veículo, matrícula e hora exata, para saber
//     quem estava com o veículo numa multa ou avaria.
//   • Detalhe: fotos dos 4 lados lado a lado (antes, ao pegar, ao devolver).
// O colaborador pega e devolve no celular pelo QR (public/checagem.html).
// Dados: server/lib/usoVeiculos.js. Usa api(), esc(), veicHtml(), _plNum().
// ------------------------------------------------------------------ //

const _uso = {
  vista: 'agora',   // agora | historico
  filtro: '',       // '' | uso | livre | semchecagem
  busca: '',
  agora: null, hist: null,
  f: { de: '', ate: '', hora: '', veiculo: '', matricula: '' },
};
const _USO_LADOS = [['frente', 'Frente'], ['traseira', 'Traseira'], ['esquerda', 'Lado esquerdo'], ['direita', 'Lado direito']];
const _USO_SIT = {
  aberto:        { r: 'Em uso', c: 'cr-chip-aviso' },
  devolvido:     { r: 'Devolvido', c: 'cr-chip-ok' },
  nao_devolvido: { r: 'Não devolvido', c: 'cr-chip-erro' },
};
const _usoQuando = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Santarem' }) : '—');
const _usoKm = (v) => (v === null || v === undefined ? '—' : `${_plNum(v)} km`);
const _usoSemZeros = (v) => String(v ?? '').trim().toUpperCase().replace(/^0+/, '');

function _usoTempo(de, ate) {
  const min = Math.max(0, Math.round(((ate ? new Date(ate) : new Date()) - new Date(de)) / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
  const d = Math.floor(h / 24);
  return `${d} dia${d > 1 ? 's' : ''}${h % 24 ? ` ${h % 24} h` : ''}`;
}

function _usoEstilo() {
  _crEstilo();
  _osEstilo();
  if (document.getElementById('uso-estilo')) return;
  const st = document.createElement('style');
  st.id = 'uso-estilo';
  st.textContent = `
    .uso-avisos { border: 1px solid var(--alerta); border-radius: var(--raio); background: var(--alerta-fundo); padding: .8rem 1rem; margin-bottom: 1rem; }
    .uso-avisos h3 { margin: 0 0 .4rem; font: 700 1rem var(--f-titulo); color: var(--alerta); }
    .uso-avisos .l { display: flex; gap: .6rem; align-items: center; flex-wrap: wrap; padding: .45rem 0; border-top: 1px solid var(--linha); font-size: .86rem; }
    .uso-avisos .l > div { flex: 1 1 260px; }
    .uso-fotos { overflow-x: auto; }
    .uso-fotos table { border-collapse: collapse; }
    .uso-fotos th { text-align: left; font: 600 .78rem var(--f-texto); color: var(--texto-2); padding: .3rem .4rem; vertical-align: bottom; }
    .uso-fotos td { padding: .25rem .4rem; font-size: .8rem; color: var(--texto-2); }
    .uso-fotos img { display: block; width: 210px; height: 148px; object-fit: cover; border-radius: 8px; border: 1px solid var(--linha); background: var(--sup-2); }
    .uso-selfie { width: 72px; height: 72px; object-fit: cover; border-radius: 10px; border: 1px solid var(--linha); float: right; margin-left: .6rem; }
    #usoBusca { width: min(100%, 320px); min-width: 300px; }
    .uso-acoes { white-space: nowrap; }
  `;
  document.head.appendChild(st);
}

async function renderUsoVeiculos() {
  _usoEstilo();
  const el = document.getElementById('conteudo');
  el.innerHTML = `
    <div class="cr-abas">
      <button class="cr-aba ${_uso.vista === 'agora' ? 'ativa' : ''}" data-usov="agora">Agora</button>
      <button class="cr-aba ${_uso.vista === 'historico' ? 'ativa' : ''}" data-usov="historico">Histórico</button>
    </div>
    <div id="usoCorpo"></div>`;
  el.querySelectorAll('[data-usov]').forEach((b) => b.onclick = () => { _uso.vista = b.dataset.usov; renderUsoVeiculos(); });
  return _uso.vista === 'agora' ? _usoAgora(true) : _usoHistorico();
}

// ---------------- Agora ----------------
async function _usoAgora(recarregar = false) {
  const el = document.getElementById('usoCorpo');
  if (recarregar || !_uso.agora) {
    el.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando…</div>';
    try { _uso.agora = await api('/usos/agora'); }
    catch (err) { if (el.isConnected) el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
    if (!el.isConnected) return; // trocou de aba enquanto carregava
  }
  const { veiculos, avisos, podeGerir } = _uso.agora;
  const regra = {
    '': () => true, uso: (v) => v.uso, livre: (v) => !v.uso, semchecagem: (v) => v.uso && !v.checagemHoje,
  };
  el.innerHTML = `
    <p class="cr-intro">O colaborador lê o QR code do veículo para pegar (matrícula, foto dele, KM e 4 fotos) e para devolver (KM e 4 fotos). Vale para caminhões, caminhonetes e carros.</p>
    ${avisos.length ? `<div class="uso-avisos"><h3>${avisos.length === 1 ? '1 veículo não foi devolvido' : `${avisos.length} usos sem devolução`}</h3>
      ${avisos.map((a) => `<div class="l">${`<div>${veicHtml(a.placa)}</div>`}
        <div>A matrícula <b>${esc(a.matricula)}</b> pegou em ${_usoQuando(a.retirado_em)} e não devolveu. O uso fechou em ${_usoQuando(a.devolvido_em)}, quando ${a.proximaMatricula ? `a matrícula <b>${esc(a.proximaMatricula)}</b>` : 'outra pessoa'} pegou.</div>
        <button class="cr-btn peq" data-usodet="${a.id}">Ver fotos</button>
        ${podeGerir ? `<button class="cr-btn peq" data-usovisto="${a.id}">Marcar como visto</button>` : ''}</div>`).join('')}</div>` : ''}
    <div class="os-cards">${[
      ['', 'Veículos'], ['uso', 'Em uso'], ['livre', 'Disponíveis'], ['semchecagem', 'Em uso sem checagem hoje'],
    ].map(([id, r]) => `<button class="os-card ${_uso.filtro === id ? 'ativo' : ''}" data-usof="${id}"><div class="n">${veiculos.filter(regra[id]).length}</div><div class="r">${r}</div></button>`).join('')}</div>
    <div class="cr-filtros"><div class="cr-campo"><label for="usoBusca">Buscar</label>
      <input id="usoBusca" type="search" placeholder="TAG, placa, modelo, cor ou matrícula" value="${esc(_uso.busca)}"></div></div>
    <div id="usoLista"></div>`;
  const listar = () => {
    const b = _uso.busca.trim().toLowerCase();
    const lista = veiculos.filter(regra[_uso.filtro])
      .filter((v) => !b || `${veicBusca(v.placa)} ${v.setor} ${v.uso?.matricula || ''}`.toLowerCase().includes(b))
      .sort((x, y) => !!y.uso - !!x.uso || veicCodigo(x.placa).localeCompare(veicCodigo(y.placa), 'pt-BR', { numeric: true }));
    const alvo = document.getElementById('usoLista');
    alvo.innerHTML = lista.length ? `<div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>Veículo</th><th>Situação</th><th>Com quem (matrícula)</th><th>Desde</th><th>KM ao pegar</th><th>Checagem de hoje</th><th></th></tr></thead>
      <tbody>${lista.map((v) => `<tr>
        <td>${veicHtml(v.placa)}</td>
        <td>${v.uso ? '<span class="cr-chip cr-chip-aviso">Em uso</span>' : '<span class="cr-chip cr-chip-ok">Disponível</span>'}</td>
        <td>${v.uso ? `<b>${esc(v.uso.matricula)}</b>` : '—'}</td>
        <td>${v.uso ? `${_usoQuando(v.uso.retirado_em)}<div class="sub">há ${_usoTempo(v.uso.retirado_em)}</div>` : '—'}</td>
        <td>${v.uso ? _usoKm(v.uso.km_inicial) : '—'}</td>
        <td>${v.checagemHoje ? 'Feita' : v.uso ? '<span class="cr-chip cr-chip-erro">Falta</span>' : '—'}</td>
        <td class="uso-acoes">${v.uso ? `<button class="cr-btn peq" data-usodet="${v.uso.id}">Ver fotos</button> ` : ''}<button class="cr-btn peq" data-usohist="${esc(v.placa)}">Histórico</button></td>
      </tr>`).join('')}</tbody></table></div>` : '<div class="cr-vazio">Nenhum veículo com esse filtro.</div>';
    _usoLigar(alvo);
  };
  listar();
  document.getElementById('usoBusca').oninput = (e) => { _uso.busca = e.target.value; listar(); };
  el.querySelectorAll('[data-usof]').forEach((b) => b.onclick = () => { _uso.filtro = b.dataset.usof; _usoAgora(); });
  const avisosEl = el.querySelector('.uso-avisos');
  if (avisosEl) _usoLigar(avisosEl);
  el.querySelectorAll('[data-usovisto]').forEach((b) => b.onclick = async () => {
    b.disabled = true;
    try { await api(`/usos/${b.dataset.usovisto}/visto`, { method: 'POST' }); _gestaoCache = null; _usoAgora(true); }
    catch (err) { alert(err.message); b.disabled = false; }
  });
}

/** Botões "Ver fotos" e "Histórico" das listas. */
function _usoLigar(raiz) {
  raiz.querySelectorAll('[data-usodet]').forEach((b) => b.onclick = () => _usoDetalhe(b.dataset.usodet));
  raiz.querySelectorAll('[data-usohist]').forEach((b) => b.onclick = () => {
    _uso.f = { de: _usoDia(-90), ate: _usoDia(0), hora: '', veiculo: veicCodigo(b.dataset.usohist), matricula: '' };
    _uso.vista = 'historico';
    renderUsoVeiculos();
  });
}

// ---------------- Histórico ----------------
function _usoDia(dias) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santarem' }).format(new Date(Date.now() + dias * 86400000));
}

async function _usoHistorico() {
  const el = document.getElementById('usoCorpo');
  const f = _uso.f;
  f.de ||= _usoDia(-7);
  f.ate ||= _usoDia(0);
  el.innerHTML = `
    <p class="cr-intro">Para uma multa, escolha o veículo e o dia e preencha a hora: aparece só quem estava com ele naquele momento.</p>
    <form class="cr-filtros" id="usoForm">
      <div class="cr-campo"><label for="usoVeic">Veículo (TAG ou placa)</label><input id="usoVeic" list="usoVeics" value="${esc(f.veiculo)}" placeholder="Todos" autocomplete="off"><datalist id="usoVeics"></datalist></div>
      <div class="cr-campo"><label for="usoDe">De</label><input type="date" id="usoDe" value="${esc(f.de)}" required></div>
      <div class="cr-campo"><label for="usoHora">Hora exata (opcional)</label><input type="time" id="usoHora" value="${esc(f.hora)}"></div>
      <div class="cr-campo"><label for="usoAte">Até</label><input type="date" id="usoAte" value="${esc(f.ate)}" ${f.hora ? 'disabled' : ''}></div>
      <div class="cr-campo"><label for="usoMat">Matrícula</label><input id="usoMat" value="${esc(f.matricula)}" placeholder="Todas" autocomplete="off"></div>
      <button class="cr-btn peq">Buscar</button>
    </form>
    <div id="usoRes"><div class="estado-global"><span class="spinner"></span> Carregando…</div></div>`;
  document.getElementById('usoVeics').innerHTML = veicOpcoes([...new Set([..._vid.porPlaca.values()].map((v) => v.placa))]);
  const hora = document.getElementById('usoHora');
  hora.oninput = () => { document.getElementById('usoAte').disabled = !!hora.value; };
  document.getElementById('usoForm').onsubmit = (e) => {
    e.preventDefault();
    _uso.f = {
      de: document.getElementById('usoDe').value, ate: document.getElementById('usoAte').value, hora: hora.value,
      veiculo: document.getElementById('usoVeic').value.trim(), matricula: document.getElementById('usoMat').value.trim(),
    };
    _usoHistorico();
  };
  const res = document.getElementById('usoRes');
  const v = veicResolver(f.veiculo);
  if (v.erro) { res.innerHTML = `<div class="aviso-erro">⚠️ ${esc(v.erro)}</div>`; return; }
  if (!f.hora && f.ate < f.de) { res.innerHTML = '<div class="aviso-erro">⚠️ A data final é antes da inicial.</div>'; return; }
  const p = new URLSearchParams({ de: f.de, ate: f.ate });
  if (f.hora) p.set('hora', f.hora);
  if (v.placa) p.set('placa', v.placa);
  if (f.matricula) p.set('matricula', f.matricula);
  let d;
  try { d = await api(`/usos?${p}`); }
  catch (err) { if (res.isConnected) res.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  if (!res.isConnected) return;
  const rodou = (u) => (u.km_final !== null && u.km_final >= u.km_inicial ? _usoKm(u.km_final - u.km_inicial) : '—');
  res.innerHTML = `${d.cortado ? '<div class="aviso-erro">⚠️ São muitos usos: mostrando os 1.000 mais recentes. Diminua o período ou escolha um veículo.</div>' : ''}
    ${d.usos.length ? `<div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>Veículo</th><th>Matrícula</th><th>Pegou</th><th>Devolveu</th><th>Tempo</th><th>Rodou</th><th>Situação</th><th></th></tr></thead>
      <tbody>${d.usos.map((u) => `<tr>
        <td>${veicHtml(u.placa)}</td><td><b>${esc(u.matricula)}</b></td>
        <td>${_usoQuando(u.retirado_em)}<div class="sub">${_usoKm(u.km_inicial)}</div></td>
        <td>${u.devolvido_em ? `${_usoQuando(u.devolvido_em)}<div class="sub">${_usoKm(u.km_final)}${_usoOutra(u) ? ` · por ${esc(u.devolvido_por)}` : ''}</div>` : '—'}</td>
        <td>${_usoTempo(u.retirado_em, u.devolvido_em)}</td><td>${rodou(u)}</td>
        <td><span class="cr-chip ${_USO_SIT[u.situacao].c}">${_USO_SIT[u.situacao].r}</span></td>
        <td><button class="cr-btn peq" data-usodet="${u.id}">Ver fotos</button></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="cr-vazio">${f.hora ? 'Ninguém estava com o veículo nesse momento, pelos registros.' : 'Nenhum uso nesse período.'}</div>`}`;
  _usoLigar(res);
}

/** Outra matrícula fez a devolução? */
const _usoOutra = (u) => !!u.devolvido_por && _usoSemZeros(u.devolvido_por) !== _usoSemZeros(u.matricula);

// ---------------- Detalhe (fotos lado a lado) ----------------
async function _usoDetalhe(id) {
  const el = document.getElementById('usoCorpo');
  el.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando as fotos…</div>';
  let d;
  try { d = await api(`/usos/${id}`); }
  catch (err) { if (el.isConnected) el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  if (!el.isConnected) return;
  const u = d.uso;
  const foto = (m, lado) => {
    if (!m.lados.includes(lado)) return 'sem foto';
    const url = `/api/frota/usos/${m.uso}/foto/${m.momento}/${lado}`;
    return `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${esc(m.titulo)}" loading="lazy"></a>`;
  };
  const selfie = `/api/frota/usos/${u.id}/foto-colaborador`;
  el.innerHTML = `
    <div class="cr-botoes" style="margin:0 0 .8rem"><button class="cr-btn peq" id="usoVoltar">‹ Voltar</button></div>
    ${u.temSelfie ? `<a href="${selfie}" target="_blank" rel="noopener"><img class="uso-selfie" src="${selfie}" alt="foto de quem pegou"></a>` : ''}
    <div>${veicHtml(u.placa)} <span class="cr-chip ${_USO_SIT[u.situacao].c}">${_USO_SIT[u.situacao].r}</span></div>
    <div class="cr-resumo" style="margin-top:.6rem">
      <span>Matrícula <b>${esc(u.matricula)}</b></span>
      <span>Pegou em <b>${_usoQuando(u.retirado_em)}</b> com ${_usoKm(u.km_inicial)}</span>
      ${u.situacao === 'devolvido' ? `<span>Devolveu em <b>${_usoQuando(u.devolvido_em)}</b> com ${_usoKm(u.km_final)}${_usoOutra(u) ? ` (devolvido pela matrícula <b>${esc(u.devolvido_por)}</b>)` : ''}</span>` : ''}
      ${u.situacao === 'nao_devolvido' ? `<span>Não devolveu. Fechou em <b>${_usoQuando(u.devolvido_em)}</b>, com ${_usoKm(u.km_final)}, quando outra pessoa pegou</span>` : ''}
    </div>
    ${u.obs_inicio ? `<p class="cr-intro">Observação ao pegar: ${esc(u.obs_inicio)}</p>` : ''}
    ${u.obs_fim ? `<p class="cr-intro">Observação ao devolver: ${esc(u.obs_fim)}</p>` : ''}
    <div class="uso-fotos" style="clear:both"><table>
      <thead><tr><th></th>${d.momentos.map((m) => `<th>${esc(m.titulo)}<br>${_usoQuando(m.em)} · matrícula ${esc(m.quem)}</th>`).join('')}</tr></thead>
      <tbody>${_USO_LADOS.map(([lado, nome]) => `<tr><th>${nome}</th>${d.momentos.map((m) => `<td>${foto(m, lado)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  document.getElementById('usoVoltar').onclick = () => renderUsoVeiculos();
}
