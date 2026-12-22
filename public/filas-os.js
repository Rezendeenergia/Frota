'use strict';

// ------------------------------------------------------------------ //
// Telas "Aprovações" e "Pagamentos" (filas por cargo)
//   • Itens do menu, com a quantidade esperando, só para quem tem o cargo
//     no Portal Rezende (super admin vê as duas).
//   • Aviso com os botões no alto dos Indicadores, a tela de entrada.
//   • Aprovar direto da fila; pagar abre a OS no formulário de pagamento.
// Dados: GET /api/frota/filas (server/lib/filasOs.js).
// Endereços: /frota?aba=aprovacoes e /frota?aba=pagamentos.
// ------------------------------------------------------------------ //

let _filasTelas = { aprovacoes: false, pagamentos: false };
let _filasDados = null;

/** Chamada uma vez, quando a Central abre. */
function filasIniciar(telas) {
  if (telas) _filasTelas = telas;
  for (const nome of ['aprovacoes', 'pagamentos']) {
    document.querySelector(`.nav-item[data-aba="${nome}"]`).hidden = !_filasTelas[nome];
  }
  // A própria tela da fila carrega os dados quando é a primeira a abrir
  if ((_filasTelas.aprovacoes || _filasTelas.pagamentos) && !['aprovacoes', 'pagamentos'].includes(abaAtiva)) {
    _filasCarregar().then(filasAvisoEntrada).catch(() => { /* o menu continua funcionando sem a contagem */ });
  }
}

async function _filasCarregar() {
  _filasDados = await api('/filas');
  for (const nome of ['aprovacoes', 'pagamentos']) {
    const el = document.querySelector(`.nav-conta[data-fila="${nome}"]`);
    const n = _filasDados[nome]?.esperando.length || 0;
    el.textContent = n;
    el.hidden = !n;
  }
  return _filasDados;
}

/** Botões no alto da tela de entrada (Indicadores). */
function filasAvisoEntrada() {
  const pagina = document.getElementById('conteudo');
  if (abaAtiva !== 'indicadores' || (!_filasTelas.aprovacoes && !_filasTelas.pagamentos)) return;
  _filasEstilo();
  document.getElementById('filasEntrada')?.remove();
  const d = _filasDados;
  const botao = (nome, titulo, uma, varias) => {
    if (!_filasTelas[nome]) return '';
    const n = d?.[nome]?.esperando.length;
    const texto = n === undefined ? 'Abrir a lista' : n === 0 ? 'Nada esperando agora' : n === 1 ? uma : `${n} ${varias}`;
    return `<button class="fila-botao ${n ? 'tem' : ''}" data-fila-ir="${nome}"><b>${titulo}</b><span>${texto}</span></button>`;
  };
  const el = document.createElement('div');
  el.id = 'filasEntrada';
  el.className = 'fila-entrada';
  el.innerHTML = botao('aprovacoes', 'Ir para Aprovações', '1 ordem de serviço esperando aprovação', 'ordens de serviço esperando aprovação')
    + botao('pagamentos', 'Ir para Pagamentos', '1 ordem de serviço esperando pagamento', 'ordens de serviço esperando pagamento');
  el.querySelectorAll('[data-fila-ir]').forEach((b) => b.addEventListener('click', () => trocarAba(b.dataset.filaIr)));
  pagina.prepend(el);
}

function _filasEstilo() {
  _crEstilo();
  _osEstilo();
  _cadEstilo();
  if (document.getElementById('filas-estilo')) return;
  const st = document.createElement('style');
  st.id = 'filas-estilo';
  st.textContent = `
    .fila-entrada { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); gap: .8rem; margin-bottom: 1.25rem; }
    .fila-botao { display: flex; flex-direction: column; gap: .2rem; text-align: left; padding: .9rem 1.1rem; cursor: pointer;
      background: var(--sup); color: var(--texto); border: 1px solid var(--linha-forte); border-radius: var(--raio); font: .85rem var(--f-texto); }
    .fila-botao b { font: 700 1.05rem var(--f-titulo); }
    .fila-botao span { color: var(--texto-3); }
    .fila-botao:hover { border-color: var(--laranja); }
    .fila-botao.tem { border-color: var(--laranja); background: var(--laranja-fundo); }
    .fila-botao.tem span { color: var(--laranja-texto); font-weight: 600; }
    .fila-item { background: var(--sup); border: 1px solid var(--linha); border-radius: var(--raio); padding: 1rem 1.1rem; margin-bottom: .9rem; }
    .fila-topo { display: flex; gap: .6rem; align-items: center; flex-wrap: wrap; }
    .fila-topo h4 { margin: 0; font: 700 1rem var(--f-titulo); }
    .fila-topo .esp { flex: 1; }
    .fila-desc { margin: .35rem 0 .5rem; font-size: .88rem; }
    .fila-sub { font-size: .78rem; color: var(--texto-3); }
    .fila-valor { font: 700 1.2rem var(--f-titulo); font-variant-numeric: tabular-nums; }
    .fila-tit { font: 700 .95rem var(--f-titulo); margin: 1.5rem 0 .6rem; }
    .fila-orc { display: inline-flex; align-items: center; text-decoration: none; }
    .fila-item .cr-btn.principal { flex: 0 0 auto; }
  `;
  document.head.appendChild(st);
}

async function renderFila(nome, aviso = '') {
  _filasEstilo();
  const el = document.getElementById('conteudo');
  if (!_filasTelas[nome]) {
    const cargo = nome === 'aprovacoes' ? 'Aprovação' : 'Pagamento';
    el.innerHTML = `<div class="cr-vazio">Esta tela é de quem tem o cargo ${cargo}. A TI libera no Portal Rezende, em Acessos › Central da Frota.</div>`;
    return;
  }
  el.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando…</div>';
  let d;
  try { d = await _filasCarregar(); }
  catch (err) {
    if (abaAtiva === nome) el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`;
    return;
  }
  if (abaAtiva !== nome) return; // a pessoa já foi para outra tela
  const fila = d[nome];
  if (!fila) { // o cargo mudou no portal com a Central aberta
    _filasTelas = d.telas;
    renderFila(nome);
    return;
  }
  el.innerHTML = (aviso ? `<div class="cr-msg ok" role="status">${esc(aviso)}</div>` : '')
    + (nome === 'aprovacoes' ? _filaAprovacoesHtml(fila) : _filaPagamentosHtml(fila));
  el.querySelectorAll('[data-fila-os]').forEach((b) => b.addEventListener('click', () => _filaAbrirOs(b.dataset.filaOs, nome)));
  el.querySelectorAll('[data-fila-aprovar]').forEach((b) => b.addEventListener('click', () => _filaAprovar(b, fila)));
}

function _filaTopo(o, extra) {
  return `
    <div class="fila-topo">
      <h4>${esc(o.numero)}</h4>
      ${veicHtml(o.placa)}
      ${extra}
      <span class="esp"></span>
      <button class="cr-btn peq" data-fila-os="${o.id}">Ver a OS</button>
    </div>
    <p class="fila-desc">${esc(o.descricao || '')}</p>
    <p class="fila-sub" style="margin:0 0 .5rem">Pedido ${esc(o.pedido)} · Obra: ${esc(obrasTexto(o))}</p>`;
}

function _filaAprovacoesHtml(fila) {
  const itens = fila.esperando.map((o) => `
    <article class="fila-item">
      ${o.pendencias.length ? `<div class="cr-msg erro" style="margin:0 0 .6rem">Ainda não dá para aprovar. ${esc(o.pendencias.join(' '))}</div>` : ''}
      ${_filaTopo(o, `<span class="cr-chip cr-chip-aviso">Pedido ${o.diasEsperando ? 'há ' + _gDias(o.diasEsperando) : 'hoje'}</span>`)}
      ${o.cotacoes.map((c, i) => `
        <div class="os-cot">
          <div class="f"><b>${esc(c.fornecedor)}</b>${i === 0 && o.cotacoes.length > 1 ? ' <span class="cr-chip cr-chip-ok">Menor preço</span>' : ''}
            ${c.itens.length ? `<div class="fila-sub">${c.itens.map((x) => `${_cadNum(x.quantidade)} × ${esc(x.nome)}${x.valor_unitario != null ? ` a ${moeda(x.valor_unitario)}` : ''}`).join(' · ')}</div>` : ''}
            <div class="fila-sub">${[c.prazoDias != null ? `${c.prazoDias} dia(s)` : '', esc(c.obs || '')].filter(Boolean).join(' · ')}</div></div>
          <div class="v">${moeda(c.valor)}</div>
          ${c.temAnexo ? `<a class="cr-btn peq fila-orc" target="_blank" rel="noopener" href="/api/frota/os/${o.id}/cotacoes/${c.id}/anexo">Orçamento</a>` : ''}
          ${c.possoAprovar && !o.pendencias.length ? `<button class="cr-btn peq principal" data-fila-aprovar="${c.id}" data-os="${o.id}">Aprovar</button>`
            : fila.possoAprovar && !c.possoAprovar ? '<span class="cr-chip cr-chip-aviso">Acima do seu limite</span>' : ''}
        </div>`).join('')}
    </article>`).join('');
  return `
    ${fila.possoAprovar ? '' : '<div class="cr-ajuda" style="margin-bottom:.8rem">Você acompanha esta tela. Para aprovar, é preciso ter o cargo Aprovação no Portal Rezende.</div>'}
    ${itens || '<div class="cr-vazio">Nenhuma ordem de serviço esperando aprovação.</div>'}
    ${fila.emCotacao.length ? `
      <h3 class="fila-tit">Ainda em cotação (${fila.emCotacao.length})</h3>
      <p class="fila-sub" style="margin:0 0 .6rem">Entram na lista de cima quando o comprador clicar em “Pedir aprovação”.</p>
      <div class="tabela-wrap"><table>
        <thead><tr><th>OS</th><th>Veículo</th><th>Serviço</th><th>Cotações</th><th>Menor cotação</th><th></th></tr></thead>
        <tbody>${fila.emCotacao.map((o) => `<tr><td><strong>${esc(o.numero)}</strong></td><td>${veicHtml(o.placa)}</td><td>${esc(o.descricao || '')}</td>
          <td>${o.qtdCotacoes}</td><td>${o.menorValor != null ? moeda(o.menorValor) : '—'}</td>
          <td><button class="cr-btn peq" data-fila-os="${o.id}">Ver a OS</button></td></tr>`).join('')}</tbody>
      </table></div>` : ''}`;
}

function _filaPagamentosHtml(fila) {
  const total = fila.esperando.reduce((s, o) => s + o.valor, 0);
  const itens = fila.esperando.map((o) => `
    <article class="fila-item">
      ${_filaTopo(o, pedidoHtml(o.pedido))}
      <div class="fila-topo">
        <div class="esp"><b>${esc(o.fornecedor || '')}</b>
          <div class="fila-sub">Aprovada em ${_crBr(o.aprovadoEm)}${o.aprovadoPor ? ` por ${esc(o.aprovadoPor.split('@')[0])}` : ''}</div></div>
        <span class="fila-valor">${moeda(o.valor)}</span>
        ${fila.possoPagar ? `<button class="cr-btn peq principal" data-fila-os="${o.id}">Registrar pagamento</button>` : ''}
      </div>
      <dl class="os-dl" style="margin-top:.6rem">${[['Vencimento', _crBr(o.vencimento)], ...dadosPagamento(o.dadosFornecedor, o.aprovadoEm)]
        .filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    </article>`).join('');
  return `
    ${fila.possoPagar ? '' : '<div class="cr-ajuda" style="margin-bottom:.8rem">Você acompanha esta tela. Para registrar pagamento, é preciso ter o cargo Pagamento no Portal Rezende.</div>'}
    ${itens ? `<p class="fila-sub" style="margin:0 0 .8rem">${fila.esperando.length} esperando · total de <b>${moeda(total)}</b></p>${itens}`
      : '<div class="cr-vazio">Nenhuma ordem de serviço esperando pagamento.</div>'}`;
}

/** Abre a OS na Manutenção; o botão de voltar dela traz a pessoa para a fila. */
function _filaAbrirOs(id, origem) {
  _os.origem = origem;
  _os.aberta = Number(id);
  _manutSubAtiva = 'os';
  trocarAba('manutencao');
}

async function _filaAprovar(botao, fila) {
  const o = fila.esperando.find((x) => String(x.id) === botao.dataset.os);
  const c = o.cotacoes.find((x) => String(x.id) === botao.dataset.filaAprovar);
  if (!confirm(`Aprovar ${c.fornecedor} por ${moeda(c.valor)} na ${o.numero}?`)) return;
  await _osAcao(`/os/${o.id}/aprovar`, { cotacao_id: c.id }, botao, null, () => {
    _gestaoCache = null; // os números dos Indicadores mudaram
    return renderFila('aprovacoes', `${o.numero} aprovada: ${c.fornecedor}, ${moeda(c.valor)}. Agora está com o financeiro.`);
  });
}
