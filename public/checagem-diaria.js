'use strict';

// ------------------------------------------------------------------ //
// Manutenção › Plano › Checagem diária (auditoria)
//
// O operador faz a checagem no celular pelo QR code colado na máquina
// (public/checagem.html): máquinas, caminhões, caminhonetes e carros (estes com
// KM e 4 fotos, uma de cada lado). Aqui o setor de frota vê, por dia: quais
// fizeram, quem fez, a hora, o horímetro, os problemas e as fotos; abre OS
// corretiva a partir de um problema; e gera/imprime os QR codes.
//
// Usa api(), esc() de frota.js, _crBr() de compras-rua.js, _pl/_plIrParaOs
// de plano-manutencao.js. Rotas em server/lib/checagemDiaria.js.
// ------------------------------------------------------------------ //

const _chk = {
  data: null,      // dia mostrado (AAAA-MM-DD)
  placa: null,     // histórico de uma máquina (quando escolhido)
  dados: null,
  filtro: '',      // '' | feita | problema | sem
  cat: '',         // '' | maquina | caminhao | leve
};
const _CHK_CAT = { maquina: 'Máquinas', caminhao: 'Caminhões', leve: 'Caminhonetes e carros' };
const _CHK_CAT1 = { maquina: 'Máquina', caminhao: 'Caminhão', leve: 'Caminhonete / carro' };
const _CHK_LADOS = { frente: 'Frente', traseira: 'Traseira', esquerda: 'Lado esquerdo', direita: 'Lado direito' };
/** Horímetro ou KM da checagem. */
const _chkLeitura = (c) => (c.km != null ? `${_plNum(c.km, 0)} km` : c.horimetro != null ? `${_plNum(c.horimetro, 1)} h` : '—');

const _CHK_SIT = {
  ok:       { r: 'OK', c: 'cr-chip-ok' },
  problema: { r: 'Problema', c: 'cr-chip-erro' },
  tratado:  { r: 'Problema tratado', c: 'os-chip-info' },
  sem:      { r: 'Sem checagem', c: 'cr-chip-aviso' },
};

function _chkEstilo() {
  if (document.getElementById('chk-estilo')) return;
  const st = document.createElement('style');
  st.id = 'chk-estilo';
  st.textContent = `
    .pl-ev.chk { background: var(--neutro-fundo, var(--sup-2)); color: var(--texto-2); }
    .pl-ev.chk.prob { background: var(--alerta-fundo); color: var(--alerta); }
    .chk-topo { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; margin-bottom: .7rem; }
    .chk-det { margin: .4rem 0 .2rem; padding: 0; list-style: none; }
    .chk-det li { display: flex; gap: .5rem; align-items: flex-start; padding: .25rem 0; border-bottom: 1px solid var(--linha); font-size: .86rem; }
    .chk-det li .s { flex: 0 0 auto; font-weight: 700; }
    .chk-det li.ok .s { color: var(--ok); }
    .chk-det li.prob { background: var(--alerta-fundo); }
    .chk-det li.prob .s { color: var(--alerta); }
    .chk-det li.na .s { color: var(--texto-2); }
    .chk-lados { display: flex; gap: .4rem; flex-wrap: wrap; margin: .4rem 0; }
    .chk-lados a { text-align: center; font-size: .75rem; color: var(--texto-2); text-decoration: none; }
    .chk-lados img { display: block; width: 120px; height: 84px; object-fit: cover; border-radius: 6px; border: 1px solid var(--linha); }
    .chk-det img { height: 72px; border-radius: 6px; cursor: zoom-in; }
    .chk-selfie { width: 84px; height: 84px; object-fit: cover; border-radius: 10px; border: 1px solid var(--linha); }
    .chk-qr { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: .5rem; }
    .chk-qr .c { border: 1px solid var(--linha); border-radius: var(--raio-p); padding: .5rem .7rem; background: var(--sup); font-size: .84rem; }
  `;
  document.head.appendChild(st);
}

/** Resumo por dia para o calendário (null = módulo indisponível). */
async function _chkResumo() {
  try { return await api('/checagem/resumo'); } catch { return null; }
}


async function _plChecagem(recarregar = false) {
  _chkEstilo();
  const el = document.getElementById('plCorpo');
  const hoje = _pl.dados.hoje;
  _chk.data ||= hoje;
  if (!_chk.dados || recarregar || _chk.dados.data !== _chk.data || (_chk.dados.placa || null) !== (_chk.placa || null)) {
    el.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando as checagens…</div>';
    try {
      _chk.dados = await api(`/checagem?${_chk.placa ? `placa=${encodeURIComponent(_chk.placa)}` : `data=${_chk.data}`}`);
    } catch (err) { el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  }
  if (_chk.placa) return _chkHistorico(el);
  const { maquinas, checagens, podeGerir } = _chk.dados;
  const porPlaca = {};
  for (const c of checagens) (porPlaca[c.placa] ||= []).push(c);
  const b = _pl.busca.trim().toLowerCase();
  const linhas = maquinas.map((m) => {
    const cs = porPlaca[m.placa] || [];
    const sit = !cs.length ? 'sem' : cs.some((c) => c.situacao === 'problema') ? 'problema' : cs.some((c) => c.situacao === 'tratado') ? 'tratado' : 'ok';
    return { ...m, cs, sit };
  });
  // Checagens de placas que não estão na lista de máquinas (ex.: tipo mudou) também aparecem.
  for (const [placa, cs] of Object.entries(porPlaca)) {
    if (!linhas.some((l) => l.placa === placa)) linhas.push({ placa, modelo: '', setor: '', categoria: cs[0].categoria || 'maquina', qr: true, cs, sit: cs.some((c) => c.situacao === 'problema') ? 'problema' : 'ok' });
  }
  const porCat = linhas.filter((l) => !_chk.cat || l.categoria === _chk.cat);
  const conta = (s) => porCat.filter((l) => (s === 'feita' ? l.sit !== 'sem' : l.sit === s)).length;
  const filtrada = porCat
    .filter((l) => !_chk.filtro || (_chk.filtro === 'feita' ? l.sit !== 'sem' : l.sit === _chk.filtro))
    .filter((l) => !b || `${veicBusca(l.placa)} ${l.modelo} ${l.setor}`.toLowerCase().includes(b))
    .sort((x, y) => ({ problema: 0, sem: 1, tratado: 2, ok: 3 }[x.sit] - { problema: 0, sem: 1, tratado: 2, ok: 3 }[y.sit]) || x.placa.localeCompare(y.placa));
  const semQr = maquinas.filter((m) => !m.qr).length;
  const cats = Object.keys(_CHK_CAT).filter((k) => linhas.some((l) => l.categoria === k));
  const hora = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Santarem' });
  el.innerHTML = `
    <p class="cr-intro">O colaborador faz a checagem no celular, pelo QR code colado no veículo, antes de começar a trabalhar, com a matrícula e uma foto dele. Caminhões, caminhonetes e carros informam o KM e tiram 4 fotos (uma de cada lado). Aqui você confere quem fez, as fotos e os veículos que ficaram sem checagem.</p>
    ${semQr ? `<div class="pl-dica">${semQr} veículo(s) ainda sem QR code.${podeGerir ? ' <button class="cr-btn peq" id="chkGerar">Gerar QR codes</button>' : ''}</div>` : ''}
    <div class="chk-topo">
      <button class="cr-btn peq" id="chkAnt">‹</button>
      <input type="date" id="chkData" value="${esc(_chk.data)}" max="${esc(hoje)}" style="width:auto">
      <button class="cr-btn peq" id="chkProx" ${_chk.data >= hoje ? 'disabled' : ''}>›</button>
      <button class="cr-btn peq" id="chkHoje">Hoje</button>
      <span style="flex:1"></span>
      ${cats.length > 1 ? `<select id="chkCat" style="width:auto"><option value="">Todos os tipos</option>${cats.map((k) => `<option value="${k}" ${_chk.cat === k ? 'selected' : ''}>${_CHK_CAT[k]}</option>`).join('')}</select>` : ''}
      <button class="cr-btn peq" id="chkQr">QR codes</button>
    </div>
    <div class="os-cards">${[
      ['', porCat.length, _chk.cat ? _CHK_CAT[_chk.cat] : 'Veículos'], ['feita', conta('feita'), 'Fizeram a checagem'], ['sem', conta('sem'), 'Sem checagem'],
      ['problema', conta('problema'), 'Com problema em aberto'], ['tratado', conta('tratado'), 'Problema tratado'],
    ].map(([id, n, r]) => `<button class="os-card ${_chk.filtro === id ? 'ativo' : ''}" data-chkf="${id}"><div class="n">${n}</div><div class="r">${r}</div></button>`).join('')}</div>
    ${filtrada.length ? `<div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>Veículo</th><th>Situação</th><th>Quem fez (matrícula)</th><th>Horímetro / KM</th><th>Problemas</th><th></th></tr></thead>
      <tbody>${filtrada.map((l) => `<tr>
        <td>${veicHtml(l.placa)}<div class="sub">${esc([_CHK_CAT1[l.categoria], l.setor, l.qr ? '' : 'sem QR'].filter(Boolean).join(' · '))}</div></td>
        <td><span class="cr-chip ${_CHK_SIT[l.sit].c}">${_CHK_SIT[l.sit].r}</span></td>
        <td>${l.cs.map((c) => `${esc(c.operador)} <span class="sub">${hora(c.feito_em)}</span>`).join('<br>') || '—'}</td>
        <td>${l.cs.length ? _chkLeitura(l.cs[0]) : '—'}</td>
        <td>${l.cs.reduce((s, c) => s + (c.problemas || 0), 0) || '—'}</td>
        <td style="white-space:nowrap">${l.cs.length ? `<button class="cr-btn peq" data-chkver="${esc(l.placa)}">Ver</button>` : ''}
          <button class="cr-btn peq" data-chkhist="${esc(l.placa)}" title="Últimos 90 dias deste veículo">Histórico</button></td>
      </tr><tr data-chkdet="${esc(l.placa)}" hidden><td colspan="6"></td></tr>`).join('')}</tbody></table></div>`
    : `<div class="cr-vazio">${maquinas.length ? 'Nenhum veículo com esse filtro.' : 'Nenhum veículo cadastrado para a checagem.'}</div>`}`;
  const irPara = (d) => { _chk.data = d; _plChecagem(); };
  const soma = (n) => new Date(Date.parse(`${_chk.data}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  document.getElementById('chkAnt').onclick = () => irPara(soma(-1));
  document.getElementById('chkProx').onclick = () => irPara(soma(1));
  document.getElementById('chkHoje').onclick = () => irPara(hoje);
  document.getElementById('chkData').onchange = (e) => e.target.value && irPara(e.target.value);
  document.getElementById('chkQr').onclick = () => _chkQrTela();
  document.getElementById('chkCat')?.addEventListener('change', (e) => { _chk.cat = e.target.value; _plChecagem(); });
  document.getElementById('chkGerar')?.addEventListener('click', async (e) => { if (await _chkGerarQr(e.target)) _plChecagem(true); });
  el.querySelectorAll('[data-chkf]').forEach((bt) => bt.onclick = () => { _chk.filtro = bt.dataset.chkf; _plChecagem(); });
  el.querySelectorAll('[data-chkhist]').forEach((bt) => bt.onclick = () => { _chk.placa = bt.dataset.chkhist; _plChecagem(); });
  el.querySelectorAll('[data-chkver]').forEach((bt) => bt.onclick = () => {
    const tr = el.querySelector(`[data-chkdet="${CSS.escape(bt.dataset.chkver)}"]`);
    if (!tr.hidden) { tr.hidden = true; return; }
    tr.hidden = false;
    _chkDetalhe(tr.firstElementChild, porPlaca[bt.dataset.chkver] || []);
  });
}

/** Itens de cada checagem, fotos e ações (OS corretiva / tratado). */
function _chkDetalhe(alvo, cs) {
  const pode = _chk.dados.podeGerir;
  const hora = (iso) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Santarem' });
  alvo.innerHTML = cs.map((c) => `<div style="margin:.3rem 0 .8rem">
      ${c.foto_operador ? `<a href="/api/frota/checagem/${c.id}/foto-colaborador" target="_blank" rel="noopener" style="float:right;margin-left:.6rem"><img class="chk-selfie" src="/api/frota/checagem/${c.id}/foto-colaborador" alt="foto de quem fez" loading="lazy"></a>` : ''}
      <div><b>${esc(c.operador)}</b> · ${hora(c.feito_em)} · ${c.km != null ? 'KM' : 'horímetro'} ${_chkLeitura(c)}
        · <span class="cr-chip ${_CHK_SIT[c.situacao].c}">${_CHK_SIT[c.situacao].r}</span>
        ${c.os_id ? ` <button class="cr-btn peq" data-chkos="${c.os_id}">Ver OS</button>` : ''}</div>
      ${c.obs ? `<div class="sub">Observação: ${esc(c.obs)}</div>` : ''}
      ${c.tratado_por ? `<div class="sub">Tratado por ${esc(c.tratado_por)}${c.tratado_obs ? `: ${esc(c.tratado_obs)}` : ''}</div>` : ''}
      ${(c.fotos_lados || []).length ? `<div class="chk-lados">${c.fotos_lados.map((l) => `<a href="/api/frota/checagem/${c.id}/lado/${encodeURIComponent(l)}" target="_blank" rel="noopener"><img src="/api/frota/checagem/${c.id}/lado/${encodeURIComponent(l)}" alt="" loading="lazy">${esc(_CHK_LADOS[l] || l)}</a>`).join('')}</div>` : ''}
      <ul class="chk-det">${(c.itens || []).map((i, n) => ({ ...i, n })).sort((a, b) => (a.ok === false ? 0 : 1) - (b.ok === false ? 0 : 1) || a.n - b.n).map((i) => `<li class="${i.na ? 'na' : i.ok ? 'ok' : 'prob'}">
        <span class="s">${i.na ? '—' : i.ok ? '✓' : '⚠'}</span>
        <span style="flex:1">${esc(i.item)}${i.na ? ' <span class="sub">(não tem)</span>' : ''}${i.obs ? `<div class="sub">${esc(i.obs)}</div>` : ''}</span>
        ${i.foto !== null && i.foto !== undefined ? `<a href="/api/frota/checagem/${c.id}/foto/${i.foto}" target="_blank" rel="noopener"><img src="/api/frota/checagem/${c.id}/foto/${i.foto}" alt="foto" loading="lazy"></a>` : ''}
      </li>`).join('')}</ul>
      ${pode && c.situacao === 'problema' ? `<div style="display:flex;gap:.4rem;flex-wrap:wrap">
        <button class="cr-btn principal peq" data-chkabrir="${c.id}">Abrir OS corretiva</button>
        <button class="cr-btn peq" data-chktratar="${c.id}">Resolvido sem OS</button></div><div data-chkmsg="${c.id}"></div>` : ''}
    </div>`).join('');
  alvo.querySelectorAll('[data-chkos]').forEach((bt) => bt.onclick = () => _plIrParaOs(Number(bt.dataset.chkos)));
  alvo.querySelectorAll('[data-chkabrir]').forEach((bt) => bt.onclick = async () => {
    if (!confirm('Abrir uma OS corretiva com os itens que deram problema?')) return;
    bt.disabled = true;
    try {
      const r = await api(`/checagem/${bt.dataset.chkabrir}/os`, { method: 'POST' });
      _plIrParaOs(r.os.id);
    } catch (err) { alvo.querySelector(`[data-chkmsg="${bt.dataset.chkabrir}"]`).innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`; bt.disabled = false; }
  });
  alvo.querySelectorAll('[data-chktratar]').forEach((bt) => bt.onclick = async () => {
    const obs = prompt('O que foi feito? (ex.: completou o óleo na hora)');
    if (obs === null) return;
    bt.disabled = true;
    try {
      await api(`/checagem/${bt.dataset.chktratar}/tratar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ obs }) });
      _plChecagem(true);
    } catch (err) { alvo.querySelector(`[data-chkmsg="${bt.dataset.chktratar}"]`).innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`; bt.disabled = false; }
  });
}

/** Últimos 90 dias de um veículo. */
function _chkHistorico(el) {
  const { checagens, maquinas, hoje } = _chk.dados;
  const m = maquinas.find((x) => x.placa === _chk.placa) || { placa: _chk.placa, modelo: '' };
  const dias = new Set(checagens.map((c) => c.data));
  let semChecagem = 0;
  for (let k = 0; k < 30; k++) {
    const d = new Date(Date.parse(`${hoje}T12:00:00Z`) - k * 86400000).toISOString().slice(0, 10);
    if (!dias.has(d)) semChecagem += 1;
  }
  el.innerHTML = `
    <div class="chk-topo"><button class="cr-btn peq" id="chkVoltar">‹ Voltar para o dia</button>
      ${veicHtml(m.placa)}</div>
    <p class="cr-ajuda">Últimos 90 dias: ${checagens.length} checagem(ns). Nos últimos 30 dias, ${semChecagem} dia(s) sem checagem (inclui dias parados, domingos e feriados).</p>
    ${checagens.length ? `<div class="tabela-wrap"><table class="cr-tabela"><thead><tr><th>Dia</th><th>Quem fez</th><th>Horímetro / KM</th><th>Situação</th><th>Problemas</th><th></th></tr></thead>
      <tbody>${checagens.map((c) => `<tr><td>${_crBr(c.data)}</td><td>${esc(c.operador)}</td><td>${_chkLeitura(c)}</td>
        <td><span class="cr-chip ${_CHK_SIT[c.situacao].c}">${_CHK_SIT[c.situacao].r}</span></td><td>${c.problemas || '—'}</td>
        <td><button class="cr-btn peq" data-chkhv="${c.id}">Ver</button></td></tr><tr data-chkhd="${c.id}" hidden><td colspan="6"></td></tr>`).join('')}</tbody></table></div>`
    : '<div class="cr-vazio">Nenhuma checagem deste veículo nos últimos 90 dias.</div>'}`;
  document.getElementById('chkVoltar').onclick = () => { _chk.placa = null; _plChecagem(); };
  el.querySelectorAll('[data-chkhv]').forEach((bt) => bt.onclick = () => {
    const tr = el.querySelector(`[data-chkhd="${bt.dataset.chkhv}"]`);
    tr.hidden = !tr.hidden;
    if (!tr.hidden) _chkDetalhe(tr.firstElementChild, checagens.filter((c) => String(c.id) === bt.dataset.chkhv));
  });
}

async function _chkGerarQr(bt) {
  bt.disabled = true;
  try {
    const r = await api('/checagem/qr/gerar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    alert(`${r.criados} QR code(s) criado(s). Use “QR codes” para imprimir.`);
    return true;
  } catch (err) { alert(err.message); bt.disabled = false; return false; }
}

/** Lista dos QR codes: imprimir, abrir o link, trocar o código. */
async function _chkQrTela() {
  const el = document.getElementById('plCorpo');
  el.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando os QR codes…</div>';
  let d;
  try { d = await api('/checagem/qr'); } catch (err) { el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  const sem = d.maquinas.filter((m) => !m.link).length;
  el.innerHTML = `
    <div class="chk-topo"><button class="cr-btn peq" id="chkVoltar">‹ Voltar</button>
      <b style="font-family:var(--f-titulo);font-size:1.05rem">QR codes da checagem diária</b><span style="flex:1"></span>
      ${d.podeGerir && sem ? `<button class="cr-btn peq" id="chkGerar">Gerar QR dos ${sem} veículo(s) sem QR</button>` : ''}
      <button class="cr-btn principal peq" id="chkImprimir" style="flex:0 0 auto">Imprimir todos</button></div>
    <p class="cr-ajuda">Imprima e cole na cabine. Cada QR só abre a checagem do seu veículo e fica ligado à placa (trocar a TAG não muda o QR). Se um QR for perdido ou copiado, use “Trocar código”: o antigo para de funcionar e você imprime o novo.</p>
    <div class="chk-qr">${d.maquinas.map((m) => `<div class="c">${veicHtml(m.placa)}<br>
      ${m.link ? `<a href="${esc(m.link)}" target="_blank" rel="noopener">Abrir no celular</a> · <a href="/api/frota/checagem/qr/folha?placas=${encodeURIComponent(m.placa)}" target="_blank" rel="noopener">Imprimir</a>
        ${d.podeGerir ? ` · <a href="#" data-trocar="${esc(m.placa)}">Trocar código</a>` : ''}` : '<span class="sub">sem QR</span>'}</div>`).join('')}</div>`;
  document.getElementById('chkVoltar').onclick = () => _plChecagem();
  document.getElementById('chkImprimir').onclick = () => window.open('/api/frota/checagem/qr/folha', '_blank', 'noopener');
  document.getElementById('chkGerar')?.addEventListener('click', async (e) => { await _chkGerarQr(e.target); _chkQrTela(); });
  el.querySelectorAll('[data-trocar]').forEach((a) => a.onclick = async (e) => {
    e.preventDefault();
    if (!confirm(`Trocar o código da ${veicCurto(a.dataset.trocar)}? O QR que está colado no veículo para de funcionar.`)) return;
    try { await api(`/checagem/qr/${encodeURIComponent(a.dataset.trocar)}/trocar`, { method: 'POST' }); _chkQrTela(); } catch (err) { alert(err.message); }
  });
}
