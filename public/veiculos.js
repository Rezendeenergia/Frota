'use strict';

// ------------------------------------------------------------------ //
// ABA: Veículos — cadastro completo da frota
//   Lista (filtros e CSV) · Vencimentos do licenciamento · Localidades ·
//   Pendências de cadastro · Importar (site antigo) · Ficha do veículo.
// Endereço: /frota?aba=veiculos&sub=lista&v=<código>
// Dados: /api/frota/veiculos* (server/lib/veiculos.js).
// Usa esc(), moeda(), api(), cardInd() de frota.js e o estilo cr-* de compras-rua.js.
// ------------------------------------------------------------------ //

const _VE_SUBS = [
  { id: 'lista', rotulo: 'Frota completa' },
  { id: 'vencimentos', rotulo: 'Vencimentos' },
  { id: 'localidades', rotulo: 'Localidades' },
  { id: 'pendencias', rotulo: 'Pendências' },
  { id: 'importar', rotulo: 'Importar', soEditor: true },
];

const _ve = { dados: null, sub: null, filtro: { q: '', cat: '', loc: '', prop: '', setor: '' }, ficha: null };

const _veData = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—');
const _veNum = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString('pt-BR'));

function _veUrl() {
  const p = new URLSearchParams({ aba: 'veiculos' });
  if (_ve.sub && _ve.sub !== 'lista') p.set('sub', _ve.sub);
  if (_ve.ficha) p.set('v', _ve.ficha);
  history.replaceState(null, '', '/frota?' + p.toString());
}

/** TAG, placa, modelo e cor; o que não está no abastecimento mostra o que houver no complemento. */
function _veId(v) {
  if (v.noAbast) return veicHtml(v.placa || v.codigo);
  return `<strong>${esc(v.equipamento || v.placa || v.codigo)}</strong>${v.modelo ? `<div class="ve-sub">${esc(v.modelo)}</div>` : ''}`;
}

function _veChipLic(v) {
  if (v.lic === 'atrasado') return `<span class="chip chip-corretiva">Atrasado há ${Math.abs(v.licDias)} d</span>`;
  if (v.lic === 'vence_logo') return `<span class="chip chip-serv">Vence em ${v.licDias} d</span>`;
  if (v.lic === 'em_dia') return `<span class="chip chip-preventiva">${_veData(v.licenciamentoVence)}</span>`;
  return v.placa && /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(v.placa) ? '<span class="chip">A confirmar</span>' : '<span class="ve-sub">—</span>';
}

async function renderVeiculos(subPedida) {
  _crEstilo();
  _veEstilo();
  const url = new URLSearchParams(location.search);
  if (!subPedida && url.get('v')) _ve.ficha = url.get('v');
  let sub = subPedida || _ve.sub || url.get('sub') || 'lista';
  if (!_VE_SUBS.some((s) => s.id === sub)) sub = 'lista';
  _ve.sub = sub;
  const el = document.getElementById('conteudo');
  if (!_ve.dados) {
    el.innerHTML = '<div class="estado-global">Carregando a frota…</div>';
    try { _ve.dados = await api('/veiculos'); }
    catch (err) { el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  }
  const d = _ve.dados;
  const subs = _VE_SUBS.filter((s) => !s.soEditor || d.podeEditar);
  el.innerHTML = `
    ${_veCards(d)}
    <div class="cr-abas" role="tablist">
      ${subs.map((s) => `<button class="cr-aba ${s.id === sub ? 'ativa' : ''}" data-vsub="${s.id}" role="tab">${esc(s.rotulo)}${s.id === 'pendencias' ? ` <span class="ve-badge">${d.itens.filter((v) => v.pendencias.length).length}</span>` : ''}</button>`).join('')}
    </div>
    <div id="veSub"></div>
    <div id="veFicha"></div>`;
  el.querySelectorAll('[data-vsub]').forEach((b) => b.addEventListener('click', () => { _ve.ficha = null; renderVeiculos(b.dataset.vsub); }));
  const alvo = document.getElementById('veSub');
  if (sub === 'lista') _veLista(alvo);
  else if (sub === 'vencimentos') _veVencimentos(alvo);
  else if (sub === 'localidades') _veLocalidades(alvo);
  else if (sub === 'pendencias') _vePendencias(alvo);
  else _veImportar(alvo);
  _veUrl();
  if (_ve.ficha) abrirFichaVeiculo(_ve.ficha);
}

function _veCards(d) {
  const it = d.itens;
  const proprios = it.filter((v) => v.propriedade === 'PRÓPRIO');
  const locados = it.filter((v) => v.propriedade === 'LOCADO');
  const imobilizado = proprios.reduce((s, v) => s + (v.valorNfFipe || 0), 0);
  const semValor = proprios.filter((v) => v.valorNfFipe == null).length;
  const locacao = it.reduce((s, v) => s + (v.valorLocacao || 0), 0);
  const atras = it.filter((v) => v.lic === 'atrasado').length;
  const logo = it.filter((v) => v.lic === 'vence_logo').length;
  return `<div class="indicadores-grid">
    ${cardInd('Itens na frota', it.length, '', `${proprios.length} próprios · ${locados.length} locados`)}
    ${cardInd('Patrimônio (próprios)', moeda(imobilizado), '', semValor ? `${semValor} sem valor NF/FIPE` : 'valor NF/FIPE')}
    ${d.custosFixos ? cardInd('Locação de veículos', moeda(locacao), 'laranja', '/mês (Custos Fixos)') : ''}
    ${cardInd('Licenciamento', atras, atras ? 'alerta' : '', `atrasados · ${logo} vencem em 30 dias`)}
    ${cardInd('Com pendência', it.filter((v) => v.pendencias.length).length, '', 'de cadastro')}
  </div>`;
}

// ---------------- Lista ----------------

function _veFiltrados() {
  const f = _ve.filtro;
  const q = f.q.toLowerCase().trim();
  return _ve.dados.itens.filter((v) =>
    (!f.cat || v.categoria === f.cat) && (!f.loc || (v.localidade || '') === f.loc) &&
    (!f.prop || v.propriedade === f.prop) && (!f.setor || (v.setor || '') === f.setor) &&
    (!q || [v.codigo, v.placa, v.equipamento, v.cor, v.marca, v.modelo, v.locadora, v.renavam, v.chassi].some((x) => String(x || '').toLowerCase().includes(q))));
}

function _veOpcoes(campo, rotulo, atual) {
  const vals = [...new Set(_ve.dados.itens.map((v) => v[campo]).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'pt-BR'));
  return `<option value="">${esc(rotulo)}: todas</option>` + vals.map((v) => `<option ${v === atual ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

function _veLista(alvo) {
  const f = _ve.filtro;
  alvo.innerHTML = `
    <div class="ve-filtros">
      <input id="veQ" type="search" placeholder="TAG, placa, modelo, cor, RENAVAM…" value="${esc(f.q)}">
      <select id="veCat">${_veOpcoes('categoria', 'Categoria', f.cat)}</select>
      <select id="veLoc">${_veOpcoes('localidade', 'Localidade', f.loc)}</select>
      <select id="veProp"><option value="">Propriedade: todas</option><option ${f.prop === 'PRÓPRIO' ? 'selected' : ''}>PRÓPRIO</option><option ${f.prop === 'LOCADO' ? 'selected' : ''}>LOCADO</option></select>
      <select id="veSetor">${_veOpcoes('setor', 'Setor', f.setor)}</select>
      <button class="g-btn" id="veCsv" type="button">⬇ Baixar CSV</button>
    </div>
    <div id="veTabela"></div>`;
  const pintar = () => {
    const rs = _veFiltrados();
    document.getElementById('veTabela').innerHTML = `
      <p class="ve-sub">${rs.length} de ${_ve.dados.itens.length} itens. Clique numa linha para abrir a ficha.</p>
      <div class="tabela-wrap"><table class="ve-tab">
        <thead><tr><th>Veículo</th><th>Categoria</th><th>Ano</th><th>Setor</th><th>Localidade</th><th>Propriedade</th>${_ve.dados.custosFixos ? '<th style="text-align:right">Locação/mês</th>' : ''}<th style="text-align:right">NF/FIPE</th><th>Licenciamento</th><th>Pend.</th></tr></thead>
        <tbody>${rs.map((v) => `<tr data-v="${esc(v.codigo)}">
          <td>${_veId(v)}</td>
          <td><span class="chip">${esc(v.categoria || '—')}</span></td>
          <td>${esc(v.ano || '—')}</td>
          <td>${esc(v.setor || '—')}</td>
          <td>${esc(v.localidade || '—')}</td>
          <td>${esc(v.propriedade || '—')}${v.locadora && v.propriedade === 'LOCADO' ? ` <span class="ve-sub">${esc(v.locadora)}</span>` : ''}</td>
          ${_ve.dados.custosFixos ? `<td style="text-align:right">${v.valorLocacao ? moeda(v.valorLocacao) : '—'}</td>` : ''}
          <td style="text-align:right">${v.valorNfFipe != null ? moeda(v.valorNfFipe) : '—'}</td>
          <td>${_veChipLic(v)}</td>
          <td>${v.pendencias.length ? `<span class="chip chip-serv" title="${esc(v.pendencias.join(' · '))}">${v.pendencias.length}</span>` : ''}</td>
        </tr>`).join('')}</tbody>
      </table></div>`;
    document.querySelectorAll('#veTabela tr[data-v]').forEach((tr) => tr.addEventListener('click', () => abrirFichaVeiculo(tr.dataset.v)));
  };
  const liga = (id, campo, ev = 'change') => document.getElementById(id).addEventListener(ev, (e) => { f[campo] = e.target.value; pintar(); });
  liga('veQ', 'q', 'input'); liga('veCat', 'cat'); liga('veLoc', 'loc'); liga('veProp', 'prop'); liga('veSetor', 'setor');
  document.getElementById('veCsv').addEventListener('click', () => _veCsv(_veFiltrados()));
  pintar();
}

function _veCsv(rs) {
  const cols = [
    ['TAG', 'equipamento'], ['Placa', 'placa'], ['Marca', 'marca'], ['Modelo', 'modelo'], ['Cor', 'cor'], ['Código', 'codigo'], ['Categoria', 'categoria'],
    ['Ano', 'ano'], ['Ano modelo', 'anoModelo'], ['Setor', 'setor'], ['Localidade', 'localidade'], ['Propriedade', 'propriedade'], ['Locadora', 'locadora'],
    ...(_ve.dados.custosFixos ? [['Locação R$/mês', 'valorLocacao']] : []), ['Valor NF/FIPE', 'valorNfFipe'], ['RENAVAM', 'renavam'], ['Chassi', 'chassi'], ['UF', 'uf'],
    ['Licenciamento vence', 'licenciamentoVence'], ['Rastreador', 'rastreador'], ['Pendências', 'pendencias'],
  ];
  const cel = (x) => {
    if (x == null) return '';
    if (Array.isArray(x)) x = x.join(' | ');
    if (typeof x === 'number') return String(x).replace('.', ',');
    const t = String(x);
    return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const csv = '﻿' + [cols.map((c) => c[0]).join(';'), ...rs.map((v) => cols.map((c) => cel(v[c[1]])).join(';'))].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `frota-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
}

// ---------------- Vencimentos ----------------

function _veVencimentos(alvo) {
  const comData = _ve.dados.itens.filter((v) => v.licenciamentoVence).sort((a, b) => a.licDias - b.licDias);
  const aConfirmar = _ve.dados.itens.filter((v) => !v.licenciamentoVence && v.placa && /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(v.placa));
  const porMes = {};
  for (const v of comData) { const k = v.licenciamentoVence.slice(0, 7); porMes[k] = (porMes[k] || 0) + 1; }
  const meses = Object.entries(porMes).sort();
  const max = Math.max(1, ...meses.map((m) => m[1]));
  const nomeMes = (k) => { const [a, m] = k.split('-'); return ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'][+m - 1] + '/' + a.slice(2); };
  alvo.innerHTML = `
    <div class="secao"><h3 class="secao-titulo">Vencimentos por mês</h3>
      <div class="hbar-lista">${meses.map(([k, n]) => `<div class="hbar-linha"><span class="hbar-nome">${nomeMes(k)}</span><div class="hbar-trilho"><div class="hbar-barra" style="width:calc((100% - 6rem) * ${n / max})"></div><span class="hbar-valor">${n} ${n === 1 ? 'veículo' : 'veículos'}</span></div></div>`).join('') || '<p class="ve-sub">Nenhuma data cadastrada ainda.</p>'}</div>
    </div>
    <div class="secao"><h3 class="secao-titulo">Licenciamento (${comData.length} com data)</h3>
      <div class="tabela-wrap"><table class="ve-tab">
        <thead><tr><th>Veículo</th><th>Categoria</th><th>Último exercício pago</th><th>Vence</th><th>Situação</th><th>CRLV</th></tr></thead>
        <tbody>${comData.map((v) => `<tr data-v="${esc(v.codigo)}"><td>${_veId(v)}</td><td>${esc(v.categoria || '—')}</td>
          <td>${esc(v.crlvExercicio || '—')}</td><td>${_veData(v.licenciamentoVence)}</td><td>${_veChipLic(v)}</td><td>${v.temCrlv ? 'PDF' : '—'}</td></tr>`).join('')}</tbody>
      </table></div>
      ${aConfirmar.length ? `<p class="ve-sub">${aConfirmar.length} placas sem data de licenciamento: ${aConfirmar.map((v) => esc(veicCurto(v.placa))).join(', ')}.</p>` : ''}
    </div>`;
  alvo.querySelectorAll('tr[data-v]').forEach((tr) => tr.addEventListener('click', () => abrirFichaVeiculo(tr.dataset.v)));
}

// ---------------- Localidades ----------------

function _veLocalidades(alvo) {
  const it = _ve.dados.itens;
  const cont = {};
  for (const v of it) { const k = v.localidade || 'SEM LOCALIDADE'; cont[k] = (cont[k] || 0) + 1; }
  const lista = Object.entries(cont).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...lista.map((l) => l[1]));
  const desat = it.filter((v) => !v.localidade || (v.localidadeDias != null && v.localidadeDias > 30) || !v.localidadeEm).sort((a, b) => (b.localidadeDias ?? 1e9) - (a.localidadeDias ?? 1e9));
  alvo.innerHTML = `
    <div class="secao"><h3 class="secao-titulo">Veículos por localidade</h3>
      <div class="hbar-lista">${lista.map(([k, n]) => `<div class="hbar-linha ve-clicavel" data-loc="${esc(k)}"><span class="hbar-nome">${esc(k)}</span><div class="hbar-trilho"><div class="hbar-barra" style="width:calc((100% - 6rem) * ${n / max})"></div><span class="hbar-valor">${n}</span></div></div>`).join('')}</div>
      <p class="ve-sub">Clique numa localidade para ver os veículos na lista.</p>
    </div>
    <div class="secao"><h3 class="secao-titulo">Para atualizar (${desat.length})</h3>
      <p class="ve-sub">Sem localidade, nunca confirmada na Central ou sem atualizar há mais de 30 dias. Abra a ficha para informar onde o veículo está; cada mudança fica no histórico com data e autor.</p>
      <div class="tabela-wrap"><table class="ve-tab">
        <thead><tr><th>Veículo</th><th>Categoria</th><th>Localidade</th><th>Atualizada</th><th>Por</th></tr></thead>
        <tbody>${desat.map((v) => `<tr data-v="${esc(v.codigo)}"><td>${_veId(v)}</td><td>${esc(v.categoria || '—')}</td>
          <td>${esc(v.localidade || '—')}</td><td>${v.localidadeEm ? `há ${v.localidadeDias} dias` : 'nunca na Central'}</td><td class="ve-sub">${esc(v.localidadePor || '—')}</td></tr>`).join('')}</tbody>
      </table></div>
    </div>`;
  alvo.querySelectorAll('[data-loc]').forEach((b) => b.addEventListener('click', () => {
    _ve.filtro = { q: '', cat: '', loc: b.dataset.loc === 'SEM LOCALIDADE' ? '' : b.dataset.loc, prop: '', setor: '' };
    renderVeiculos('lista');
  }));
  alvo.querySelectorAll('tr[data-v]').forEach((tr) => tr.addEventListener('click', () => abrirFichaVeiculo(tr.dataset.v)));
}

// ---------------- Pendências ----------------

function _vePendencias(alvo) {
  const it = _ve.dados.itens.filter((v) => v.pendencias.length);
  const tipos = {};
  for (const v of it) for (const p of v.pendencias) { const k = p.replace(/ há \d+ dias$/, '').replace(/^Documento: .*/, 'Documento com observação').replace(/^TAG .* repetida.*/, 'TAG repetida'); tipos[k] = (tipos[k] || 0) + 1; }
  alvo.innerHTML = `
    <div class="secao"><h3 class="secao-titulo">Pendências de cadastro (${it.length} itens)</h3>
      <div class="g-plano-resumo">${Object.entries(tipos).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span class="chip">${esc(k)}: ${n}</span>`).join('')}</div>
      <div class="tabela-wrap"><table class="ve-tab">
        <thead><tr><th>Veículo</th><th>Categoria</th><th>O que falta</th></tr></thead>
        <tbody>${it.map((v) => `<tr data-v="${esc(v.codigo)}"><td>${_veId(v)}</td><td>${esc(v.categoria || '—')}</td>
          <td>${v.pendencias.map((p) => `<span class="chip chip-serv ve-pend">${esc(p)}</span>`).join(' ')}</td></tr>`).join('')}</tbody>
      </table></div>
    </div>`;
  alvo.querySelectorAll('tr[data-v]').forEach((tr) => tr.addEventListener('click', () => abrirFichaVeiculo(tr.dataset.v)));
}

// ---------------- Importar ----------------

function _veImportar(alvo) {
  alvo.innerHTML = `
    <div class="secao"><h3 class="secao-titulo">Importar o site antigo da frota</h3>
      <p>Escolha o arquivo <strong>index.html</strong> do site "Frota Rezende". O sistema lê os veículos (RENAVAM, chassi, valor NF/FIPE, licenciamento, localidade) e guarda os CRLVs em PDF numa pasta protegida.</p>
      <p class="ve-sub">Pode importar de novo quando o arquivo for atualizado: os dados são atualizados pelo código do veículo, e a localidade já atualizada aqui na Central não é sobrescrita.</p>
      <input type="file" id="veArq" accept=".html,text/html">
      <button class="g-btn" id="veImp" type="button" disabled>Importar</button>
      <div id="veImpRes" style="margin-top:.75rem"></div>
    </div>`;
  const arq = document.getElementById('veArq');
  const bt = document.getElementById('veImp');
  arq.addEventListener('change', () => { bt.disabled = !arq.files.length; });
  bt.addEventListener('click', async () => {
    const f = arq.files[0];
    if (!f) return;
    bt.disabled = true;
    const res = document.getElementById('veImpRes');
    res.innerHTML = '<span class="ve-sub">Enviando e importando… pode levar até um minuto.</span>';
    try {
      const r = await fetch('/api/frota/veiculos/importar-site', { method: 'POST', headers: { 'Content-Type': 'text/html' }, body: await f.text() });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.erro || `Erro ${r.status}`);
      res.innerHTML = `<div class="ve-ok">✅ ${j.itens} itens importados (${j.novos} novos) e ${j.crlvs} CRLVs guardados.${j.falhasPdf?.length ? ` Não consegui guardar o CRLV de: ${j.falhasPdf.map(esc).join(', ')}.` : ''}</div>`;
      _ve.dados = null;
      setTimeout(() => renderVeiculos('pendencias'), 1500);
    } catch (err) {
      res.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`;
      bt.disabled = false;
    }
  });
}

// ---------------- Ficha ----------------

async function abrirFichaVeiculo(codigo) {
  _ve.ficha = codigo;
  _veUrl();
  const el = document.getElementById('veFicha');
  if (!el) return;
  el.innerHTML = `<div class="ve-fundo"><div class="ve-painel"><div class="ve-sub">Abrindo a ficha…</div></div></div>`;
  let f;
  try { f = await api('/veiculos/' + encodeURIComponent(codigo)); }
  catch (err) { el.innerHTML = `<div class="ve-fundo"><div class="ve-painel"><button class="ve-fechar" type="button">✕</button><div class="aviso-erro">⚠️ ${esc(err.message)}</div></div></div>`; _veLigarFechar(el); return; }
  const v = f.item;
  const linha = (rot, val) => `<div class="ve-campo"><span>${esc(rot)}</span><strong>${val == null || val === '' ? '—' : val}</strong></div>`;
  const statusOs = { cotacao: 'Em cotação', pagamento: 'Aprovada, falta pagamento', execucao: 'Em execução', concluida: 'Concluída', cancelada: 'Cancelada' };
  el.innerHTML = `<div class="ve-fundo"><div class="ve-painel" role="dialog" aria-label="Ficha do veículo">
    <button class="ve-fechar" type="button" aria-label="Fechar">✕</button>
    <h2 class="ve-titulo">${_veId(v)}</h2>
    ${v.pendencias.length ? `<div class="g-plano-resumo">${v.pendencias.map((p) => `<span class="chip chip-serv">${esc(p)}</span>`).join('')}</div>` : ''}

    <h3 class="secao-titulo">Cadastro</h3>
    <div class="ve-grade">
      ${linha('TAG', esc(v.equipamento))}${linha('Placa', esc(v.placa))}${linha('Categoria', esc(v.categoria))}${linha('Setor', esc(v.setor))}${linha('Propriedade', esc(v.propriedade))}
      ${linha('Ano / modelo', esc([v.ano, v.anoModelo].filter(Boolean).join(' / ')))}${linha('Cor', esc(v.cor))}${linha('Combustível', esc(v.combustivel))}
      ${linha('Tanque', v.tanque ? esc(v.tanque) + ' L' : '')}${linha('KM no cadastro', _veNum(v.km))}${linha('Rastreador', esc(v.rastreador))}
    </div>

    <h3 class="secao-titulo">Documentos</h3>
    <div class="ve-grade">
      ${linha('RENAVAM', esc(v.renavam))}${linha('Chassi', esc(v.chassi))}${linha('UF', esc(v.uf))}
      ${linha('CRLV em nome de', esc(v.nomeCrlv))}${linha('Situação', esc(v.situacaoDoc || (v.crlvConferido ? 'Conferido' : '')))}${linha('Último exercício pago', esc(v.crlvExercicio))}
      ${linha('Licenciamento vence', _veChipLic(v))}${linha('Valor NF/FIPE', v.valorNfFipe != null ? moeda(v.valorNfFipe) : '')}
      ${linha('CRLV', v.temCrlv ? `<a href="/api/frota/veiculos/${encodeURIComponent(v.codigo)}/crlv" target="_blank" rel="noopener">Abrir PDF</a>` : '')}
    </div>
    ${v.temCrlv ? `<p><a class="g-btn" href="/api/frota/veiculos/${encodeURIComponent(v.codigo)}/crlv?baixar=1" download>Baixar CRLV</a></p>` : ''}
    ${f.podeEditar ? `<details class="ve-editar"><summary>Editar documentos</summary>
      <form id="veFormDoc" class="ve-form">
        <label>RENAVAM<input name="renavam" value="${esc(v.renavam || '')}" inputmode="numeric"></label>
        <label>Chassi<input name="chassi" value="${esc(v.chassi || '')}"></label>
        <label>UF<input name="uf" value="${esc(v.uf || '')}" maxlength="2"></label>
        <label>Ano modelo<input name="anoModelo" value="${esc(v.anoModelo || '')}" inputmode="numeric"></label>
        <label>CRLV em nome de<input name="nomeCrlv" value="${esc(v.nomeCrlv || '')}"></label>
        <label>Situação do documento<input name="situacaoDoc" value="${esc(v.situacaoDoc || '')}" placeholder="ex.: Em transferência"></label>
        <label>Último exercício pago<input name="crlvExercicio" value="${esc(v.crlvExercicio || '')}" inputmode="numeric"></label>
        <label>Licenciamento vence<input name="licenciamentoVence" type="date" value="${esc(v.licenciamentoVence || '')}"></label>
        <label>Valor NF/FIPE (R$)<input name="valorNfFipe" value="${v.valorNfFipe != null ? esc(String(v.valorNfFipe).replace('.', ',')) : ''}" inputmode="decimal"></label>
        <label class="ve-check"><input name="crlvConferido" type="checkbox" ${v.crlvConferido ? 'checked' : ''}> CRLV conferido</label>
        <label class="ve-larga">Observação<input name="obs" value="${esc(v.obs || '')}"></label>
        <label class="ve-larga">Anexar/trocar CRLV (PDF)<input name="crlv" type="file" accept="application/pdf"></label>
        <div class="ve-larga"><button class="g-btn" type="submit">Salvar</button> <span id="veDocMsg" class="ve-sub"></span></div>
      </form></details>` : ''}

    <h3 class="secao-titulo">Localidade</h3>
    <form id="veFormLoc" class="ve-form ve-form-loc">
      <label>Onde está agora<input name="localidade" value="${esc(v.localidade || '')}" list="veLocs" required></label>
      <label>Observação<input name="obs" placeholder="opcional"></label>
      <div><button class="g-btn" type="submit">Atualizar localidade</button> <span id="veLocMsg" class="ve-sub"></span></div>
      <datalist id="veLocs">${[...new Set((_ve.dados?.itens || []).map((x) => x.localidade).filter(Boolean))].sort().map((l) => `<option value="${esc(l)}">`).join('')}</datalist>
    </form>
    ${f.historicoLocalidade.length ? `<ul class="ve-hist">${f.historicoLocalidade.map((h) => `<li><strong>${esc(h.localidade)}</strong> · ${_veData(h.em)} · <span class="ve-sub">${esc(h.por)}${h.obs ? ' · ' + esc(h.obs) : ''}</span></li>`).join('')}</ul>` : '<p class="ve-sub">Sem histórico de localidade na Central ainda.</p>'}

    ${v.contrato !== undefined ? `<h3 class="secao-titulo">Contrato de locação (Custos Fixos)</h3>
      ${v.contrato ? `<div class="ve-grade">${linha('Locadora', esc(v.contrato.locadora))}${linha('Valor/mês', moeda(v.contrato.valor))}${linha('Período', `${_veData(v.contrato.inicio)} a ${_veData(v.contrato.fim)}`)}${linha('Vencimento', v.contrato.diaVencimento ? 'dia ' + esc(v.contrato.diaVencimento) : '')}</div>`
      : `<p class="ve-sub">${v.propriedade === 'LOCADO' ? 'Marcado como locado, mas sem contrato no Custos Fixos.' : 'Sem contrato de locação.'}</p>`}` : ''}

    <h3 class="secao-titulo">Ordens de serviço</h3>
    ${f.os.length ? `<ul class="ve-hist">${f.os.map((o) => `<li><a href="/frota?aba=manutencao&sub=os&os=${encodeURIComponent(o.id)}">${esc(o.numero)}</a> · ${esc(statusOs[o.status] || o.status)} · ${_veData(o.data_entrada)} · ${esc(o.descricao || '')}${o.valor_aprovado ? ' · ' + moeda(o.valor_aprovado) : ''}</li>`).join('')}</ul>` : '<p class="ve-sub">Nenhuma OS.</p>'}

    <h3 class="secao-titulo">Plano de manutenção</h3>
    ${f.plano.length ? `<ul class="ve-hist">${f.plano.map((p) => `<li>${esc(p.servico)} · ${p.situacao === 'vencido' ? '<span class="chip chip-corretiva">Vencido</span>' : p.situacao === 'proximo' ? '<span class="chip chip-serv">Chegando</span>' : '<span class="chip chip-preventiva">Em dia</span>'} · previsto ${_veData(p.previsto)}</li>`).join('')}</ul>` : '<p class="ve-sub">Nenhuma preventiva cadastrada. <a href="/frota?aba=manutencao&sub=plano">Cadastrar</a></p>'}

    <h3 class="secao-titulo">Últimos abastecimentos</h3>
    ${f.abastecimentos.length ? `<div class="tabela-wrap"><table class="ve-tab"><thead><tr><th>Data</th><th>Posto</th><th>Combustível</th><th style="text-align:right">Litros</th><th style="text-align:right">Valor</th><th style="text-align:right">KM</th></tr></thead>
      <tbody>${f.abastecimentos.map((a) => `<tr><td>${_veData(a.date || a.created_at)}</td><td>${esc(a.gas_station || '—')}</td><td>${esc(a.fuel_type || '—')}</td><td style="text-align:right">${esc(a.liters || '—')}</td><td style="text-align:right">${a.real_value ? esc(a.real_value) : '—'}</td><td style="text-align:right">${_veNum(a.km)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="ve-sub">Sem abastecimentos registrados.</p>'}
  </div></div>`;
  _veLigarFechar(el);

  document.getElementById('veFormLoc').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msg = document.getElementById('veLocMsg');
    msg.textContent = 'Salvando…';
    try {
      await api(`/veiculos/${encodeURIComponent(v.codigo)}/localidade`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ localidade: fd.get('localidade'), obs: fd.get('obs') }) });
      _ve.dados = null;
      await renderVeiculos(_ve.sub);
    } catch (err) { msg.textContent = '⚠️ ' + err.message; }
  });

  const fdoc = document.getElementById('veFormDoc');
  if (fdoc) fdoc.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(fdoc);
    const msg = document.getElementById('veDocMsg');
    msg.textContent = 'Salvando…';
    try {
      const corpo = {};
      for (const k of ['renavam', 'chassi', 'uf', 'anoModelo', 'nomeCrlv', 'situacaoDoc', 'crlvExercicio', 'licenciamentoVence', 'valorNfFipe', 'obs']) corpo[k] = fd.get(k);
      corpo.crlvConferido = fd.get('crlvConferido') === 'on';
      await api(`/veiculos/${encodeURIComponent(v.codigo)}/editar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
      const arq = fd.get('crlv');
      if (arq && arq.size) {
        const base64 = await new Promise((ok, erro) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = erro; r.readAsDataURL(arq); });
        await api(`/veiculos/${encodeURIComponent(v.codigo)}/crlv`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tipo: arq.type, base64 }) });
      }
      _ve.dados = null;
      await renderVeiculos(_ve.sub);
    } catch (err) { msg.textContent = '⚠️ ' + err.message; }
  });
}

function _veLigarFechar(el) {
  const fechar = () => { el.innerHTML = ''; _ve.ficha = null; _veUrl(); };
  el.querySelector('.ve-fechar')?.addEventListener('click', fechar);
  el.querySelector('.ve-fundo')?.addEventListener('click', (e) => { if (e.target.classList.contains('ve-fundo')) fechar(); });
}

function _veEstilo() {
  if (typeof _gEstilo === 'function') _gEstilo();
  if (document.getElementById('veEstilo')) return;
  const st = document.createElement('style');
  st.id = 'veEstilo';
  st.textContent = `
    .ve-sub { color: var(--texto-2); font-size: .8rem; }
    .ve-badge { background: var(--laranja); color: #fff; border-radius: 10px; padding: 0 .45rem; font-size: .72rem; margin-left: .2rem; }
    .ve-filtros { display: flex; flex-wrap: wrap; gap: .5rem; margin: .75rem 0; align-items: center; }
    .ve-filtros input, .ve-filtros select, .ve-form input { padding: .45rem .6rem; border: 1px solid var(--linha-forte); border-radius: 6px; background: var(--sup); color: var(--texto); font: inherit; font-size: .88rem; }
    .ve-filtros input[type=search] { flex: 1 1 240px; }
    .ve-tab tbody tr[data-v] { cursor: pointer; }
    .ve-tab tbody tr[data-v]:hover { background: var(--laranja-fundo); }
    .ve-clicavel { cursor: pointer; }
    .ve-pend { margin: .1rem 0; }
    .ve-ok { color: var(--ok); font-weight: 600; }
    .ve-fundo { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 300; display: flex; justify-content: flex-end; }
    .ve-painel { background: var(--fundo, var(--sup)); width: min(760px, 100%); height: 100%; overflow-y: auto; padding: 1.25rem 1.5rem 2rem; position: relative; box-shadow: -8px 0 24px rgba(0,0,0,.2); }
    .ve-fechar { position: absolute; top: .75rem; right: .75rem; border: none; background: none; font-size: 1.2rem; cursor: pointer; color: var(--texto); }
    .ve-titulo { margin: 0 2rem .75rem 0; font-size: 1.35rem; }
    .ve-grade { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: .5rem 1rem; margin-bottom: 1rem; }
    .ve-campo { display: flex; flex-direction: column; font-size: .88rem; }
    .ve-campo span { color: var(--texto-2); font-size: .75rem; }
    .ve-form { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: .6rem 1rem; margin: .5rem 0 1rem; align-items: end; }
    .ve-form label { display: flex; flex-direction: column; font-size: .78rem; color: var(--texto-2); gap: .2rem; }
    .ve-form .ve-larga { grid-column: 1 / -1; }
    .ve-form .ve-check { flex-direction: row; align-items: center; gap: .4rem; }
    .ve-editar summary { cursor: pointer; color: var(--laranja-texto); font-weight: 600; margin-bottom: .5rem; }
    .ve-hist { margin: .25rem 0 1rem 1rem; padding: 0; font-size: .88rem; line-height: 1.7; }`;
  document.head.appendChild(st);
}
