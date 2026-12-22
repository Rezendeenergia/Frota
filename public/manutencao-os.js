'use strict';

// ------------------------------------------------------------------ //
// ABA: Manutenção — sub-abas
//   Painel             → gráficos atuais (renderManutencao em frota.js)
//   Ordens de serviço  → abertura e andamento das OS em etapas
//   Compras da rua     → compras-rua.js
//   Plano de manutenção→ plano-manutencao.js
//   Rateio por obra    → renderRateio em cadastros.js
//
// Endereço: /frota?aba=manutencao&sub=os&os=<id>  (link do campo: ?aba=compras)
// Usa moeda(), esc(), api() de frota.js e o estilo cr-* de compras-rua.js.
// Rotas em server/lib/manutencaoOs.js.
// ------------------------------------------------------------------ //

const _MANUT_SUBS = [
  { id: 'painel', rotulo: 'Painel' },
  { id: 'os', rotulo: 'Ordens de serviço' },
  { id: 'compras', rotulo: 'Compras da rua' },
  { id: 'plano', rotulo: 'Plano de manutenção' },
  { id: 'rateio', rotulo: 'Rateio por obra' },
];

let _manutSubAtiva = null;

function renderManutencaoAbas(subPedida) {
  _crEstilo();
  _osEstilo();
  _cadEstilo();
  const url = new URLSearchParams(location.search);
  let sub = subPedida || _manutSubAtiva || url.get('sub') || 'painel';
  if (!_MANUT_SUBS.some((s) => s.id === sub)) sub = 'painel';
  _manutSubAtiva = sub;

  const el = document.getElementById('conteudo');
  el.innerHTML = `
    <div class="cr-abas os-subabas" role="tablist">
      ${_MANUT_SUBS.map((s) => `<button class="cr-aba ${s.id === sub ? 'ativa' : ''}" data-msub="${s.id}" role="tab">${esc(s.rotulo)}</button>`).join('')}
    </div>
    <div id="manutSub"></div>`;
  el.querySelectorAll('[data-msub]').forEach((b) => b.addEventListener('click', () => {
    _os.aberta = null; _os.origem = null;
    renderManutencaoAbas(b.dataset.msub);
  }));

  // Vista do plano pedida no endereço (?v=), só na primeira abertura
  if (sub === 'plano' && typeof _pl !== 'undefined' && !_pl.dados && _PL_VISTAS.some((x) => x.id === url.get('v'))) _pl.vista = url.get('v');
  _osUrl();
  if (typeof _plMarcarMenu === 'function') _plMarcarMenu();
  if (sub === 'painel') renderManutencao().then(() => configurarManutencao());
  else if (sub === 'compras') renderComprasRua();
  else if (sub === 'os') renderOs(url.get('os'));
  else if (sub === 'rateio') renderRateio();
  else renderPlano();
}

function _osUrl() {
  const p = new URLSearchParams({ aba: 'manutencao' });
  if (_manutSubAtiva && _manutSubAtiva !== 'painel') p.set('sub', _manutSubAtiva);
  if (_manutSubAtiva === 'os' && _os.aberta) p.set('os', _os.aberta);
  if (_manutSubAtiva === 'plano' && typeof _pl !== 'undefined' && _pl.vista) p.set('v', _pl.vista);
  history.replaceState(null, '', '/frota?' + p.toString());
}

// ------------------------------------------------------------------ //
// Ordens de serviço
// ------------------------------------------------------------------ //

const _os = {
  opcoes: null,
  filtros: { status: 'abertas', placa: '', de: '', ate: '' },
  ordens: [],
  aberta: null,      // id da OS aberta no detalhe
  detalhe: null,     // { os, cotacoes, historico, compras }
  editando: false,
  ocupado: false,
  origem: null,      // 'aprovacoes' ou 'pagamentos': fila de onde a pessoa veio (filas-os.js)
};

const _OS_ETAPAS = [
  { id: 'cotacao',   rotulo: 'Cotação' },
  { id: 'pagamento', rotulo: 'Pagamento' },
  { id: 'execucao',  rotulo: 'Em execução' },
  { id: 'concluida', rotulo: 'Concluída' },
];
const _OS_STATUS = {
  cotacao:   { rotulo: 'Em cotação',          classe: 'cr-chip-aviso' },
  pagamento: { rotulo: 'Aguardando pagamento', classe: 'cr-chip-aviso' },
  execucao:  { rotulo: 'Em execução',         classe: 'os-chip-info' },
  concluida: { rotulo: 'Concluída',           classe: 'cr-chip-ok' },
  cancelada: { rotulo: 'Cancelada',           classe: 'cr-chip-erro' },
};
const _OS_TIPOS = { corretiva: 'Corretiva', preventiva: 'Preventiva', preditiva: 'Preditiva' };

function _osEstilo() {
  if (document.getElementById('os-estilo')) return;
  const st = document.createElement('style');
  st.id = 'os-estilo';
  st.textContent = `
    .os-subabas { border-bottom: 1px solid var(--linha); padding-bottom: .8rem; }
    .os-chip-info { background: var(--info-fundo); color: var(--info); }
    .os-topo { display: flex; gap: .6rem; align-items: center; flex-wrap: wrap; margin-bottom: .9rem; }
    .os-topo h3 { font-family: var(--f-titulo); margin: 0; font-size: 1.15rem; }
    .os-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: .7rem; margin-bottom: 1rem; }
    .os-card { background: var(--sup); border: 1px solid var(--linha); border-radius: var(--raio); padding: .7rem .9rem; cursor: pointer; text-align: left; font: inherit; color: inherit; }
    .os-card.ativo { border-color: var(--laranja); box-shadow: 0 0 0 1px var(--laranja) inset; }
    .os-card .n { font: 700 1.5rem var(--f-titulo); }
    .os-card .r { font-size: .78rem; color: var(--texto-3); }
    .os-linha { cursor: pointer; }
    .os-linha:hover td { background: var(--sup-2); }
    .os-passos { display: flex; gap: .3rem; margin: .4rem 0 1rem; flex-wrap: wrap; }
    .os-passo { flex: 1; min-width: 110px; padding: .45rem .6rem; border-radius: var(--raio-p); background: var(--sup-2);
      font: 600 .78rem var(--f-texto); color: var(--texto-3); border-top: 3px solid var(--linha-forte); }
    .os-passo.feito { color: var(--ok); border-top-color: var(--ok); }
    .os-passo.atual { color: var(--laranja-texto); border-top-color: var(--laranja); background: var(--laranja-fundo); }
    .os-blocos { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
    .os-bloco { background: var(--sup); border: 1px solid var(--linha); border-radius: var(--raio); padding: 1rem 1.1rem; }
    .os-bloco h4 { font-family: var(--f-titulo); font-size: .95rem; margin: 0 0 .7rem; }
    .os-bloco.cheio { grid-column: 1 / -1; }
    .os-dl { display: grid; grid-template-columns: max-content 1fr; gap: .3rem .9rem; font-size: .86rem; margin: 0; }
    .os-dl dt { color: var(--texto-3); }
    .os-dl dd { margin: 0; }
    .os-cot { display: flex; gap: .6rem; align-items: center; padding: .55rem 0; border-bottom: 1px solid var(--linha); flex-wrap: wrap; }
    .os-cot:last-child { border-bottom: 0; }
    .os-cot .f { flex: 1; min-width: 160px; }
    .os-cot .v { font-weight: 700; font-variant-numeric: tabular-nums; }
    .os-cot.aprovada { background: var(--ok-fundo); border-radius: var(--raio-p); padding: .55rem .6rem; }
    .os-hist { list-style: none; margin: 0; padding: 0; font-size: .82rem; }
    .os-hist li { padding: .35rem 0 .35rem .9rem; border-left: 2px solid var(--linha-forte); position: relative; }
    .os-hist li::before { content: ''; position: absolute; left: -5px; top: .65rem; width: 8px; height: 8px; border-radius: 50%; background: var(--laranja); }
    .os-hist .q { color: var(--texto-3); font-size: .75rem; }
    .os-chk-barra { height: 6px; background: var(--sup-2); border-radius: 3px; overflow: hidden; margin-bottom: .6rem; }
    .os-chk-barra span { display: block; height: 100%; background: var(--ok); }
    .os-chk-grupo { font: 600 .74rem var(--f-texto); text-transform: uppercase; color: var(--texto-3); margin: .7rem 0 .2rem; }
    .os-chk { display: flex; gap: .5rem; align-items: center; padding: .35rem 0; border-bottom: 1px solid var(--linha); font-size: .86rem; flex-wrap: wrap; }
    .os-chk .i { width: 1.2rem; text-align: center; color: var(--texto-3); }
    .os-chk .t { flex: 1; min-width: 200px; }
    .os-chk .sub { font-size: .74rem; color: var(--texto-3); }
    .os-chk.feito .i { color: var(--ok); }
    .os-chk.feito .t { color: var(--texto-3); }
    .os-chk.nao_feito .i, .os-chk.nao_feito .t { color: var(--alerta); }
    @media (max-width: 760px) { .os-blocos { grid-template-columns: 1fr; } }
  `;
  document.head.appendChild(st);
}

async function renderOs(idInicial) {
  const alvo = document.getElementById('manutSub');
  if (!_os.opcoes) {
    alvo.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando…</div>';
    try { _os.opcoes = await api('/os/opcoes'); }
    catch (err) { alvo.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  }
  if (idInicial && /^\d+$/.test(String(idInicial))) return _osAbrir(Number(idInicial));
  if (_os.aberta) return _osAbrir(_os.aberta);
  _osLista();
}

// ---------------- Lista ----------------

function _osLista() {
  _os.origem = null; _os.aberta = null; _os.detalhe = null; _os.editando = false;
  _osUrl();
  const alvo = document.getElementById('manutSub');
  const fl = _os.filtros;
  alvo.innerHTML = `
    <div class="os-topo">
      <h3>Ordens de serviço</h3>
      <span style="flex:1"></span>
      ${_os.opcoes.podeGerir ? '<button class="cr-btn principal" id="osNova" style="flex:0 0 auto">+ Abrir OS</button>' : ''}
    </div>
    <div class="os-cards" id="osCards"></div>
    <div class="cr-filtros">
      <div class="cr-campo"><label>TAG ou placa</label><input id="osFPlaca" value="${esc(fl.placa ? veicCodigo(fl.placa) : '')}" placeholder="Todas" size="9"></div>
      <div class="cr-campo"><label>Entrada de</label><input id="osFDe" type="date" value="${esc(fl.de)}"></div>
      <div class="cr-campo"><label>até</label><input id="osFAte" type="date" value="${esc(fl.ate)}"></div>
      <button class="cr-btn peq" id="osFAplicar" style="min-height:34px">Filtrar</button>
    </div>
    <div id="osTabela"><div class="estado-global"><span class="spinner"></span> Carregando…</div></div>`;
  document.getElementById('osNova')?.addEventListener('click', () => _osFormInsercao());
  document.getElementById('osFAplicar').addEventListener('click', () => {
    const veic = veicResolver(document.getElementById('osFPlaca').value);
    if (veic.erro) { alert(veic.erro); return; }
    fl.placa = veic.placa;
    fl.de = document.getElementById('osFDe').value;
    fl.ate = document.getElementById('osFAte').value;
    _osCarregarLista();
  });
  _osCarregarLista();
}

async function _osCarregarLista() {
  const fl = _os.filtros;
  const qs = new URLSearchParams();
  if (fl.placa) qs.set('placa', fl.placa);
  if (fl.de) qs.set('de', fl.de);
  if (fl.ate) qs.set('ate', fl.ate);
  try {
    // Busca tudo do filtro e separa por situação aqui (os cartões mostram as contagens).
    const r = await api('/os?' + qs.toString());
    _os.ordens = r.ordens || [];
    _osDesenharCards();
    _osDesenharTabela();
  } catch (err) {
    const t = document.getElementById('osTabela');
    if (t) t.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`;
  }
}

function _osDesenharCards() {
  const el = document.getElementById('osCards');
  if (!el) return;
  const conta = (f) => _os.ordens.filter(f).length;
  const abertas = (o) => ['cotacao', 'pagamento', 'execucao'].includes(o.status);
  const cards = [
    { id: 'abertas', n: conta(abertas), r: 'Abertas' },
    { id: 'cotacao', n: conta((o) => o.status === 'cotacao'), r: 'Em cotação' },
    { id: 'pagamento', n: conta((o) => o.status === 'pagamento'), r: 'Aguardando pagamento' },
    { id: 'execucao', n: conta((o) => o.status === 'execucao'), r: 'Em execução' },
    { id: 'concluida', n: conta((o) => o.status === 'concluida'), r: 'Concluídas' },
    { id: '', n: _os.ordens.length, r: 'Todas' },
  ];
  el.innerHTML = cards.map((c) =>
    `<button class="os-card ${_os.filtros.status === c.id ? 'ativo' : ''}" data-st="${c.id}"><div class="n">${c.n}</div><div class="r">${esc(c.r)}</div></button>`).join('');
  el.querySelectorAll('[data-st]').forEach((b) => b.addEventListener('click', () => {
    _os.filtros.status = b.dataset.st;
    _osDesenharCards(); _osDesenharTabela();
  }));
}

function _osDesenharTabela() {
  const el = document.getElementById('osTabela');
  if (!el) return;
  const st = _os.filtros.status;
  const lista = _os.ordens.filter((o) =>
    !st ? true : st === 'abertas' ? ['cotacao', 'pagamento', 'execucao'].includes(o.status) : o.status === st);
  if (!lista.length) {
    el.innerHTML = `<div class="cr-vazio">Nenhuma OS ${st ? 'nesta situação' : 'encontrada'}.${_os.opcoes.podeGerir ? ' Use “+ Abrir OS” para lançar uma manutenção.' : ''}</div>`;
    return;
  }
  el.innerHTML = `
    <div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>OS</th><th>Entrada</th><th>Veículo</th><th>Tipo</th><th>Descrição</th><th>Fornecedor</th><th style="text-align:right">Valor</th><th>Situação</th></tr></thead>
      <tbody>${lista.map((o) => {
        const s = _OS_STATUS[o.status] || { rotulo: o.status, classe: '' };
        return `<tr class="os-linha" data-id="${o.id}">
          <td><b>${esc(o.numero)}</b><div class="sub">pedido ${esc(o.pedido_numero)}</div></td>
          <td>${_crBr(o.data_entrada)}</td>
          <td>${veicHtml(o.placa)}<div class="sub">Obra: ${esc(obrasTexto(o))}</div></td>
          <td>${esc(_OS_TIPOS[o.tipo] || o.tipo)}</td>
          <td>${esc(o.descricao)}${o.oficina ? `<div class="sub">${esc(o.oficina)}</div>` : ''}</td>
          <td>${esc(o.fornecedor || '—')}</td>
          <td class="num">${o.valor_aprovado != null ? moeda(o.valor_aprovado) : '—'}</td>
          <td><span class="cr-chip ${s.classe}">${esc(s.rotulo)}</span></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>`;
  el.querySelectorAll('.os-linha').forEach((tr) => tr.addEventListener('click', () => _osAbrir(Number(tr.dataset.id))));
}

// ---------------- Etapa 1: inserção ----------------

function _osFormInsercao(os = null) {
  _os.aberta = os?.id || null; _osUrl();
  const o = _os.opcoes;
  const alvo = document.getElementById('manutSub');
  const v = os || {};
  const sel = (lista, atual, rot = (x) => x) =>
    '<option value="">Escolha…</option>' + lista.map((x) => `<option value="${esc(x)}" ${x === atual ? 'selected' : ''}>${esc(rot(x))}</option>`).join('');
  alvo.innerHTML = `
    <div class="os-topo">
      <button class="cr-btn peq" id="osVoltar">← Voltar</button>
      <h3>${os ? `Corrigir ${esc(os.numero)}` : 'Abrir ordem de serviço'}</h3>
    </div>
    <form class="cr-form" id="osForm" novalidate style="max-width:760px">
      <p class="cr-intro">Etapa 1 de 4: dados do veículo e do problema. Depois vêm a cotação, o pagamento e a conclusão.</p>
      <div class="cr-grade">
        <div class="cr-campo">
          <label for="osPlaca">Veículo (TAG ou placa) <span class="obr">*</span></label>
          <input id="osPlaca" name="placa" list="osPlacas" autocomplete="off" value="${esc(v.placa ? veicCodigo(v.placa) : '')}" placeholder="Ex.: CAM07 ou SHF6D51">
          <datalist id="osPlacas">${veicOpcoes(o.veiculos.map((x) => x.placa))}</datalist>
          <span class="cr-ajuda" id="osVeicInfo"></span>
        </div>
        <div class="cr-campo">
          <label>Obra <span class="obr">*</span></label>
          <div id="osObras" class="cr-campo" ${v.sem_obra ? 'hidden' : ''}></div>
          <div id="osSetor" class="cr-campo" ${v.sem_obra ? '' : 'hidden'}>
            <input id="osCC" name="centro_custo" list="osCCs" value="${_cadAtr(v.centro_custo || '')}" maxlength="80" placeholder="Setor que paga (ex.: Diretoria)" aria-label="Setor que paga">
            <datalist id="osCCs">${o.centrosCusto.map((x) => `<option value="${_cadAtr(x)}">`).join('')}</datalist>
          </div>
          <label class="cad-check"><input type="checkbox" id="osSemObra" ${v.sem_obra ? 'checked' : ''}> Não é de obra (sede, diretoria)</label>
          ${os && !os.sem_obra && !os.obras?.length && os.centro_custo ? `<span class="cr-ajuda">Centro de custo antigo: ${esc(os.centro_custo)}</span>` : ''}
        </div>
        <div class="cr-campo">
          <label for="osKm">KM</label>
          <input id="osKm" name="km" type="number" inputmode="numeric" min="0" value="${esc(v.km ?? '')}">
          <span class="cr-ajuda" id="osKmInfo"></span>
        </div>
        <div class="cr-campo">
          <label for="osHor">Horímetro</label>
          <input id="osHor" name="horimetro" inputmode="decimal" value="${esc(v.horimetro ?? '')}" placeholder="Para máquinas">
        </div>
        <div class="cr-campo">
          <label for="osTipo">Tipo <span class="obr">*</span></label>
          <select id="osTipo" name="tipo">${sel(o.tipos, v.tipo, (x) => _OS_TIPOS[x] || x)}</select>
        </div>
        <div class="cr-campo">
          <label for="osData">Data de entrada <span class="obr">*</span></label>
          <input id="osData" name="data_entrada" type="date" max="${esc(o.hoje)}" value="${esc(v.data_entrada || o.hoje)}">
        </div>
        <div class="cr-campo cheio">
          <label for="osOficina">Oficina</label>
          <input id="osOficina" name="oficina" list="osForns" value="${esc(v.oficina || '')}" maxlength="150" placeholder="Onde o veículo vai ficar">
          <datalist id="osForns">${o.fornecedores.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
        </div>
        <div class="cr-campo cheio">
          <label for="osDesc">Descrição do problema ou serviço <span class="obr">*</span></label>
          <textarea id="osDesc" name="descricao" maxlength="2000">${esc(v.descricao || '')}</textarea>
        </div>
        <div class="cr-campo cheio">
          <label>Peças ou serviços pedidos</label>
          <span class="cr-ajuda">Opcional. Na cotação, o sistema mostra quem já vendeu cada peça e por quanto.</span>
          <div id="osPecas" class="cr-campo"></div>
        </div>
      </div>
      <div id="osMsg"></div>
      <div class="cr-botoes"><button type="submit" class="cr-btn principal" id="osSalvar">${os ? 'Salvar correção' : 'Abrir OS'}</button></div>
    </form>`;

  document.getElementById('osVoltar').addEventListener('click', () => (os ? _osAbrir(os.id) : _osLista()));
  const obras = linhasObras(document.getElementById('osObras'), { iniciais: v.obras || [], obras: o.obras });
  const pecas = linhasPecas(document.getElementById('osPecas'), { iniciais: v.pecas || [], nomes: o.pecas });
  const semObra = document.getElementById('osSemObra');
  semObra.addEventListener('change', () => {
    document.getElementById('osObras').hidden = semObra.checked;
    document.getElementById('osSetor').hidden = !semObra.checked;
  });
  const inPlaca = document.getElementById('osPlaca');
  const aoMudarPlaca = async () => {
    inPlaca.value = inPlaca.value.toUpperCase();
    const digitado = inPlaca.value;
    const { placa, erro } = veicResolver(digitado);
    const veic = o.veiculos.find((x) => _vidChave(x.placa) === _vidChave(placa));
    document.getElementById('osVeicInfo').textContent = erro || (veic ? [veicTexto(veic.placa), veic.setor].filter(Boolean).join(' · ') : '');
    const info = document.getElementById('osKmInfo');
    info.textContent = '';
    if (!veic) return;
    try {
      const u = await api('/os/ultimo-km?placa=' + encodeURIComponent(placa));
      if (inPlaca.value !== digitado) return;
      if (u.km != null) {
        info.textContent = `Último abastecimento: KM ${Number(u.km).toLocaleString('pt-BR')}${u.horimetro != null ? ` · horímetro ${u.horimetro}` : ''}${u.data ? ` em ${_crBr(u.data)}` : ''}`;
        const k = document.getElementById('osKm'); if (!k.value) k.value = u.km;
        const h = document.getElementById('osHor'); if (!h.value && u.horimetro != null) h.value = u.horimetro;
      }
    } catch { /* sugestão é opcional */ }
  };
  inPlaca.addEventListener('change', aoMudarPlaca);
  if (v.placa) aoMudarPlaca();

  document.getElementById('osForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dados = Object.fromEntries(new FormData(e.target).entries());
    const falta = [];
    if (!dados.placa.trim()) falta.push('veículo (TAG ou placa)');
    if (!dados.tipo) falta.push('tipo');
    if (!dados.descricao.trim()) falta.push('descrição');
    dados.sem_obra = semObra.checked;
    dados.obras = obras.ler();
    dados.pecas = pecas.ler();
    if (dados.sem_obra ? !dados.centro_custo.trim() : !dados.obras.length) falta.push(dados.sem_obra ? 'setor que paga' : 'obra');
    const msg = document.getElementById('osMsg');
    if (falta.length) { msg.innerHTML = `<div class="cr-msg erro">Falta preencher: ${esc(falta.join(', '))}.</div>`; return; }
    const { placa, erro } = veicResolver(dados.placa);
    if (erro) { msg.innerHTML = `<div class="cr-msg erro">${esc(erro)}</div>`; return; }
    dados.placa = placa;
    if (!o.veiculos.some((x) => _vidChave(x.placa) === _vidChave(placa))
      && !confirm(`${placa} não está na lista de veículos. Continuar?`)) return;
    await _osAcao(os ? `/os/${os.id}/editar` : '/os', dados, document.getElementById('osSalvar'), msg, (r) => _osAbrir(r.os.id));
  });
}

// ---------------- Detalhe ----------------

async function _osAbrir(id) {
  _os.aberta = id; _osUrl();
  const alvo = document.getElementById('manutSub');
  alvo.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando OS…</div>';
  try {
    _os.detalhe = await api('/os/' + id);
  } catch (err) {
    alvo.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div><button class="cr-btn" onclick="_osLista()">← Voltar à lista</button>`;
    return;
  }
  _osDesenharDetalhe();
}

function _osDesenharDetalhe() {
  const { os, cotacoes, historico, compras, checklist, sugestoes, regraCotacao, fornecedorPagamento } = _os.detalhe;
  const o = _os.opcoes;
  const st = _OS_STATUS[os.status] || { rotulo: os.status, classe: '' };
  const idx = _OS_ETAPAS.findIndex((e) => e.id === os.status);
  const passos = [{ id: 'insercao', rotulo: 'Inserção' }, ..._OS_ETAPAS].map((e, i) => {
    const pos = i - 1; // inserção sempre feita
    const cls = os.status === 'cancelada' ? '' : (pos < idx || os.status === 'concluida') ? 'feito' : pos === idx ? 'atual' : '';
    return `<div class="os-passo ${cls}">${i + 1}. ${esc(e.rotulo)}</div>`;
  }).join('');
  const aberta = ['cotacao', 'pagamento', 'execucao'].includes(os.status);
  const g = o.podeGerir;

  const dl = (pares) => `<dl class="os-dl">${pares.filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;

  // Fornecedores que já venderam as peças pedidas, com o último preço
  const precoDe = (s, p) => s.pecas.find((x) => x.peca_id === p.peca_id);
  const blocoSug = os.status === 'cotacao' && o.podeCotar && sugestoes?.length ? `
    <div style="margin-top:.9rem"><b style="font-size:.86rem">Quem já vende o que foi pedido</b>
      ${sugestoes.map((s) => `<div class="cad-sug"><div class="f"><b>${esc(s.nome)}</b><div class="cr-ajuda">${os.pecas.filter((p) => precoDe(s, p)).map((p) => {
        const x = precoDe(s, p);
        return `${esc(p.nome)}${x.preco != null ? `: ${moeda(x.preco)} em ${_crBr(x.em)}` : ''}`;
      }).join(' · ')}</div></div><button class="cr-btn peq" type="button" data-usar="${s.id}">Cotar com ele</button></div>`).join('')}</div>` : '';
  const rg = regraCotacao;
  const blocoRegra = rg ? `<div class="cr-msg ${rg.faltam ? '' : 'ok'}" style="margin:0 0 .6rem">${!cotacoes.length
    ? o.faixasCotacao.map((f, i, t) => `${f.ate == null ? `acima de ${moeda(t[i - 1]?.ate ?? 0)}` : `até ${moeda(f.ate)}`}: ${f.minimo}`).join(' · ').replace(/^./, (c) => `Cotações necessárias: ${c}`)
    : rg.faltam ? `Faltam ${rg.faltam} cotação(ões) para pedir aprovação: a maior é de ${moeda(rg.maior)} e pede ${rg.minimo} fornecedores diferentes.`
      : `Cotações suficientes para pedir aprovação (${rg.fornecedores} de ${rg.minimo}).`}</div>` : '';
  const itensCot = (c) => (c.itens?.length ? `<div class="cr-ajuda">${c.itens.map((i) => `${_cadNum(i.quantidade)} × ${esc(i.nome)}${i.valor_unitario != null ? ` a ${moeda(i.valor_unitario)}` : ''}`).join(' · ')}</div>` : '');
  const podeEnviar = rg && cotacoes.length && !rg.faltam && (os.obras?.length || os.sem_obra);

  // Bloco de cotações (etapa 2)
  const blocoCot = `
    <div class="os-bloco ${os.status === 'cotacao' ? 'cheio' : ''}">
      <h4>Cotações</h4>
      ${blocoRegra}
      ${os.status === 'cotacao' && !os.obras?.length && !os.sem_obra ? '<div class="cr-msg erro" style="margin:0 0 .6rem">Falta a obra desta OS. Informe em “Corrigir dados” antes de pedir aprovação.</div>' : ''}
      ${cotacoes.length ? cotacoes.map((c) => `
        <div class="os-cot ${os.cotacao_aprovada_id === c.id ? 'aprovada' : ''}">
          <div class="f"><b>${esc(c.fornecedor)}</b>
            <div class="sub" style="font-size:.76rem;color:var(--texto-3)">${c.prazo_dias != null ? `${c.prazo_dias} dia(s) · ` : ''}${esc(c.obs || '')}</div>${itensCot(c)}</div>
          <div class="v">${moeda(c.valor)}</div>
          ${c.anexo_tipo ? `<a class="cr-btn peq" style="display:inline-flex;align-items:center;text-decoration:none" target="_blank" rel="noopener" href="/api/frota/os/${os.id}/cotacoes/${c.id}/anexo">Orçamento</a>` : ''}
          ${podeEnviar && _osPodeAprovar(c.valor) ? `<button class="cr-btn peq" data-aprovar="${c.id}">✔ Aprovar</button>` : ''}
          ${os.status === 'cotacao' && o.limiteAprovacao != null && Number(c.valor) > o.limiteAprovacao ? '<span class="cr-chip cr-chip-aviso" title="Acima da alçada">Presidência</span>' : ''}
          ${os.status === 'cotacao' && o.podeCotar ? `<button class="cr-btn peq" data-remover="${c.id}" title="Remover">✕</button>` : ''}
          ${os.cotacao_aprovada_id === c.id ? '<span class="cr-chip cr-chip-ok">Aprovada</span>' : ''}
        </div>`).join('') : '<div class="cr-ajuda">Nenhuma cotação ainda.</div>'}
      ${blocoSug}
      ${os.status === 'cotacao' && o.podeCotar ? `
        <form id="osCotForm" class="cr-grade" style="margin-top:.9rem" novalidate>
          <div class="cr-campo"><label>Fornecedor <span class="obr">*</span></label><input name="fornecedor" list="osForns2" maxlength="150">
            <datalist id="osForns2">${o.fornecedores.map((x) => `<option value="${_cadAtr(x)}">`).join('')}</datalist></div>
          <div class="cr-campo"><label>Valor total (R$) <span class="obr">*</span></label><input name="valor" inputmode="decimal" placeholder="0,00"><span class="cr-ajuda" id="osCotSoma"></span></div>
          <div class="cr-campo cheio"><label>Peças e serviços cotados (quantidade e preço de cada)</label><div id="osCotItens" class="cr-campo"></div></div>
          <div class="cr-campo"><label>Prazo (dias)</label><input name="prazo_dias" type="number" min="0" inputmode="numeric"></div>
          <div class="cr-campo"><label>Orçamento (foto ou PDF)</label><input type="file" name="arquivo" accept="image/*,application/pdf"></div>
          <div class="cr-campo cheio"><label>Observação</label><input name="obs" maxlength="500"></div>
          <div class="cr-campo cheio"><div id="osCotMsg"></div>
            <div class="cr-botoes" style="margin-top:.2rem">
              <button class="cr-btn" type="submit" id="osCotSalvar">+ Incluir cotação</button>
              ${podeEnviar ? '<button class="cr-btn" type="button" id="osPedirAprov">Pedir aprovação por e-mail</button>' : ''}
            </div></div>
        </form>` : ''}
    </div>`;

  // Bloco de pagamento (etapa 3)
  let blocoPag = '';
  const blocoFornPag = os.status === 'pagamento' ? dl([
    ['Pedido', pedidoHtml(os.pedido_numero)], ['Fornecedor', `<b>${esc(os.fornecedor)}</b>`], ['Valor', `<b>${moeda(os.valor_aprovado)}</b>`],
    ['Obra', esc(obrasTexto(os))], ...dadosPagamento(fornecedorPagamento, os.aprovado_em),
  ]) + '<div style="height:.7rem"></div>' : '';
  if (os.status === 'pagamento' && o.podePagar) {
    blocoPag = `
      <div class="os-bloco">
        <h4>Pagamento</h4>
        ${blocoFornPag}
        <form id="osPagForm" class="cr-grade" novalidate>
          <div class="cr-campo"><label>Forma de pagamento <span class="obr">*</span></label>
            <select name="forma_pagamento"><option value="">Escolha…</option>${o.formasPagamento.map((x) => `<option ${x === os.forma_pagamento || (!os.forma_pagamento && x === fornecedorPagamento?.forma_pagamento) ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
          <div class="cr-campo"><label>Vencimento</label><input name="vencimento" type="date" value="${_cadAtr(os.vencimento || '')}"></div>
          <div class="cr-campo"><label>Nº da nota fiscal</label><input name="numero_nf" maxlength="60"></div>
          <div class="cr-campo"><label>Nota fiscal (foto ou PDF)</label><input type="file" name="arquivo" accept="image/*,application/pdf"></div>
          <div class="cr-campo cheio"><div id="osPagMsg"></div>
            <div class="cr-botoes" style="margin-top:.2rem"><button class="cr-btn principal" type="submit" id="osPagSalvar">Registrar pagamento</button></div></div>
        </form>
      </div>`;
  } else if (os.status === 'pagamento') {
    blocoPag = `<div class="os-bloco"><h4>Pagamento</h4>${blocoFornPag}<p class="cr-ajuda">O pedido já está com o financeiro. Aguardando o registro do pagamento.</p></div>`;
  } else if (os.pagamento_em) {
    blocoPag = `<div class="os-bloco"><h4>Pagamento</h4>${dl([
      ['Fornecedor', esc(os.fornecedor)], ['Valor', moeda(os.valor_aprovado)], ['Forma', esc(os.forma_pagamento)],
      ['Vencimento', _crBr(os.vencimento)], ['Nota fiscal', esc(os.numero_nf || '')],
      ['Anexo', os.nf_tipo ? `<a href="/api/frota/os/${os.id}/nf" target="_blank" rel="noopener">abrir nota</a>` : ''],
      ['Registrado por', esc(os.pagamento_por)], ['Em', _crBr(os.pagamento_em)],
    ])}</div>`;
  }

  // Lista de checagem (vem do plano de manutenção ou incluída na OS)
  const chk = Array.isArray(checklist) ? checklist : null;
  const pendentes = chk ? chk.filter((c) => c.situacao === 'pendente').length : 0;
  let blocoChk = '';
  if (chk && (chk.length || (aberta && g))) {
    const editavel = aberta && g;
    const grupos = [];
    for (const c of chk) {
      let gr = grupos.find((x) => x.nome === (c.grupo || ''));
      if (!gr) grupos.push(gr = { nome: c.grupo || '', itens: [] });
      gr.itens.push(c);
    }
    const feitos = chk.filter((c) => c.situacao === 'feito').length;
    const naoFeitos = chk.filter((c) => c.situacao === 'nao_feito').length;
    blocoChk = `
      <div class="os-bloco cheio">
        <h4>Lista de checagem <span class="cr-ajuda" style="font-weight:400">· ${feitos} de ${chk.length} feito(s)${naoFeitos ? ` · ${naoFeitos} não feito(s)` : ''}</span></h4>
        ${chk.length ? `<div class="os-chk-barra"><span style="width:${chk.length ? Math.round((feitos / chk.length) * 100) : 0}%"></span></div>` : ''}
        ${grupos.map((gr) => `
          ${gr.nome ? `<div class="os-chk-grupo">${esc(gr.nome)}</div>` : ''}
          ${gr.itens.map((c) => `<div class="os-chk ${c.situacao}">
            <span class="i">${c.situacao === 'feito' ? '✔' : c.situacao === 'nao_feito' ? '✕' : '○'}</span>
            <div class="t">${esc(c.item)}${c.obs ? `<div class="sub">${esc(c.obs)}</div>` : ''}${c.marcado_por ? `<div class="sub">${esc(c.marcado_por.split('@')[0])}</div>` : ''}</div>
            ${editavel ? `<button class="cr-btn peq ${c.situacao === 'feito' ? 'principal' : ''}" style="flex:0 0 auto" data-chk="${c.id}" data-sit="feito">Feito</button>
              <button class="cr-btn peq" data-chk="${c.id}" data-sit="nao_feito">Não feito</button>
              <button class="cr-btn peq" data-chkdel="${c.id}" title="Tirar da lista">✕</button>` : ''}
          </div>`).join('')}`).join('')}
        ${!chk.length ? '<div class="cr-ajuda">Nenhum item. Inclua o que será verificado ou trocado nesta OS.</div>' : ''}
        ${editavel ? `<div class="cr-filtros" style="margin-top:.6rem">
          <input id="osChkNovo" maxlength="200" placeholder="Incluir item na lista (ex.: Verificar pneus)" style="min-height:36px;flex:1;min-width:240px">
          <button class="cr-btn peq" id="osChkAdd">+ Incluir</button>
          ${chk.some((c) => c.situacao === 'pendente') ? '<button class="cr-btn peq" id="osChkTodos">Marcar pendentes como feitos</button>' : ''}
        </div>` : ''}
      </div>`;
  }

  // Bloco de conclusão (etapa 4)
  let blocoConc = '';
  if (['pagamento', 'execucao'].includes(os.status) && g) {
    blocoConc = `
      <div class="os-bloco">
        <h4>Concluir</h4>
        ${pendentes ? `<div class="cr-msg" style="margin-bottom:.5rem">⚠️ ${pendentes} item(ns) da lista de checagem ainda pendente(s).</div>` : ''}
        <form id="osConcForm" class="cr-grade" novalidate>
          <div class="cr-campo"><label>Data de conclusão</label><input name="data_conclusao" type="date" max="${esc(o.hoje)}" value="${esc(o.hoje)}"></div>
          <div class="cr-campo"><label>KM de saída</label><input name="km_saida" type="number" min="0" inputmode="numeric" value="${esc(os.km ?? '')}"></div>
          <div class="cr-campo cheio"><label>Observação</label><input name="obs" maxlength="1000"></div>
          <div class="cr-campo cheio"><div id="osConcMsg"></div>
            <div class="cr-botoes" style="margin-top:.2rem"><button class="cr-btn" type="submit" id="osConcSalvar">Concluir OS</button></div></div>
        </form>
      </div>`;
  } else if (os.status === 'concluida') {
    blocoConc = `<div class="os-bloco"><h4>Conclusão</h4>${dl([
      ['Data', _crBr(os.data_conclusao)], ['KM de saída', os.km_saida != null ? Number(os.km_saida).toLocaleString('pt-BR') : ''],
      ['Observação', esc(os.obs_conclusao || '')], ['Por', esc(os.concluido_por)],
    ])}</div>`;
  } else if (os.status === 'cancelada') {
    blocoConc = `<div class="os-bloco"><h4>Cancelada</h4>${dl([['Motivo', esc(os.motivo_cancelamento)], ['Por', esc(os.cancelado_por)], ['Em', _crBr(os.cancelado_em)]])}</div>`;
  }

  document.getElementById('manutSub').innerHTML = `
    <div class="os-topo">
      <button class="cr-btn peq" id="osVoltar">← ${_os.origem ? esc(TITULOS_ABA[_os.origem]) : 'Lista'}</button>
      <h3>${esc(os.numero)} · ${esc(veicCurto(os.placa))}</h3>
      <span class="cr-chip ${st.classe}">${esc(st.rotulo)}</span>
      <span style="flex:1"></span>
      ${aberta && g ? '<button class="cr-btn peq" id="osEditar">Corrigir dados</button><button class="cr-btn peq" id="osCancelar">Cancelar OS</button>' : ''}
    </div>
    ${os.status !== 'cancelada' ? `<div class="os-passos">${passos}</div>` : ''}
    <div class="os-blocos">
      <div class="os-bloco"><h4>Dados da OS</h4>${dl([
        ['Veículo', veicHtml(os.placa)],
        ['Tipo', esc(_OS_TIPOS[os.tipo] || os.tipo)], ['Entrada', _crBr(os.data_entrada)], ['Pedido de compra', pedidoHtml(os.pedido_numero)],
        ['Obra', esc(obrasTexto(os))], ['Centro de custo', os.sem_obra ? '' : esc(os.centro_custo || '')],
        ['KM', os.km != null ? Number(os.km).toLocaleString('pt-BR') : ''], ['Horímetro', os.horimetro != null ? esc(os.horimetro) : ''],
        ['Oficina', esc(os.oficina || '')], ['Descrição', esc(os.descricao)],
        ['Peças pedidas', (os.pecas || []).map((p) => `${_cadNum(p.quantidade)} × ${esc(p.nome)}`).join('<br>')], ['Aberta por', esc(os.criado_por)],
        ['Aprovada por', os.aprovado_por ? `${esc(os.aprovado_por)} em ${_crBr(os.aprovado_em)}` : ''],
      ])}</div>
      ${blocoChk}
      ${blocoCot}
      ${blocoPag}
      ${blocoConc}
      ${compras.length ? `<div class="os-bloco"><h4>Compras da rua ligadas</h4>${compras.map((c) =>
        `<div class="os-cot"><div class="f">${_crBr(c.data_compra)} · ${esc(c.descricao)}<div class="sub" style="font-size:.76rem;color:var(--texto-3)">${esc(c.fornecedor)}</div></div><div class="v">${moeda(c.valor)}</div></div>`).join('')}</div>` : ''}
      <div class="os-bloco cheio"><h4>Linha do tempo</h4>
        <ul class="os-hist">${historico.map((h) => `<li><b>${esc(h.acao)}</b>${h.detalhe ? ` · ${esc(h.detalhe)}` : ''}
          <div class="q">${esc(h.por.split('@')[0])} · ${new Date(h.em).toLocaleString('pt-BR', { timeZone: 'America/Santarem', dateStyle: 'short', timeStyle: 'short' })}</div></li>`).join('')}</ul>
      </div>
    </div>`;

  document.getElementById('osVoltar').addEventListener('click', () => {
    const fila = _os.origem;
    if (!fila) { _osLista(); return; }
    _os.origem = null; _os.aberta = null;
    trocarAba(fila);
  });
  document.getElementById('osEditar')?.addEventListener('click', () => _osFormInsercao(os));
  document.getElementById('osCancelar')?.addEventListener('click', async (e) => {
    const motivo = prompt(`Motivo do cancelamento da ${os.numero}:`);
    if (!motivo || !motivo.trim()) return;
    await _osAcao(`/os/${os.id}/cancelar`, { motivo }, e.target, null, () => _osAbrir(os.id));
  });
  document.querySelectorAll('[data-aprovar]').forEach((b) => b.addEventListener('click', async () => {
    const c = cotacoes.find((x) => String(x.id) === b.dataset.aprovar);
    if (!confirm(`Aprovar ${c.fornecedor} por ${moeda(c.valor)}?`)) return;
    await _osAcao(`/os/${os.id}/aprovar`, { cotacao_id: c.id }, b, null, () => _osAbrir(os.id));
  }));
  document.querySelectorAll('[data-remover]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Remover esta cotação?')) return;
    await _osAcao(`/os/${os.id}/cotacoes/${b.dataset.remover}/remover`, {}, b, null, () => _osAbrir(os.id));
  }));
  document.getElementById('osPedirAprov')?.addEventListener('click', async (e) => {
    await _osAcao(`/os/${os.id}/pedir-aprovacao`, {}, e.target, document.getElementById('osCotMsg'), (r) => {
      alert(r.enviado ? 'Pedido de aprovação enviado por e-mail.' : 'Registrado, mas o e-mail não está configurado. Avise quem aprova.');
      _osAbrir(os.id);
    });
  });
  document.querySelectorAll('[data-chk]').forEach((b) => b.addEventListener('click', async () => {
    const c = chk.find((x) => String(x.id) === b.dataset.chk);
    let situacao = b.dataset.sit;
    if (c.situacao === situacao) situacao = 'pendente'; // clicar de novo desmarca
    let obs;
    if (situacao === 'nao_feito') {
      obs = prompt('Por que não foi feito? (opcional)', c.obs || '');
      if (obs === null) return;
    }
    await _osAcao(`/os/${os.id}/checklist/${c.id}`, { situacao, obs }, b, null, () => _osAbrir(os.id));
  }));
  document.querySelectorAll('[data-chkdel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Tirar este item da lista?')) return;
    await _osAcao(`/os/${os.id}/checklist/${b.dataset.chkdel}/remover`, {}, b, null, () => _osAbrir(os.id));
  }));
  const chkNovo = document.getElementById('osChkNovo');
  const chkIncluir = async (botao) => {
    if (!chkNovo.value.trim()) return;
    await _osAcao(`/os/${os.id}/checklist`, { item: chkNovo.value }, botao, null, () => _osAbrir(os.id));
  };
  document.getElementById('osChkAdd')?.addEventListener('click', (e) => chkIncluir(e.target));
  chkNovo?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); chkIncluir(document.getElementById('osChkAdd')); } });
  document.getElementById('osChkTodos')?.addEventListener('click', async (e) => {
    const pend = chk.filter((c) => c.situacao === 'pendente');
    if (!confirm(`Marcar ${pend.length} item(ns) pendente(s) como feitos?`)) return;
    e.target.disabled = true;
    try {
      for (const c of pend) await api(`/os/${os.id}/checklist/${c.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ situacao: 'feito' }) });
    } catch (err) { alert(err.message); }
    _osAbrir(os.id);
  });
  const cotForm = document.getElementById('osCotForm');
  if (cotForm) {
    const soma = document.getElementById('osCotSoma');
    // Enquanto ninguém mexer no total, ele acompanha a soma das peças.
    let digitado = false;
    const somar = (lista) => {
      const t = lista.reduce((s, i) => s + (_cadLer(i.quantidade) ?? 1) * (_cadLer(i.valor_unitario) || 0), 0);
      if (!digitado) cotForm.valor.value = t ? t.toFixed(2).replace('.', ',') : '';
      soma.textContent = t ? `Soma das peças: ${moeda(t)}` : '';
    };
    let itens = null;
    itens = linhasPecas(document.getElementById('osCotItens'), { iniciais: os.pecas || [], nomes: o.pecas, precos: true, aoMudar: () => itens && somar(itens.ler()) });
    cotForm.valor.addEventListener('input', () => { digitado = !!cotForm.valor.value.trim(); });
    document.querySelectorAll('[data-usar]').forEach((b) => b.addEventListener('click', () => {
      const s = sugestoes.find((x) => String(x.id) === b.dataset.usar);
      cotForm.fornecedor.value = s.nome;
      digitado = false;
      itens.definir(os.pecas.map((p) => ({ ...p, valor_unitario: precoDe(s, p)?.preco ?? null })));
      somar(itens.ler());
      cotForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
    _osLigarForm('osCotForm', `/os/${os.id}/cotacoes`, 'osCotSalvar', 'osCotMsg', ['fornecedor', 'valor'], () => ({ itens: itens.ler() }), async () => {
      _os.opcoes = await api('/os/opcoes').catch(() => _os.opcoes); // fornecedor e peças novos já aparecem nas listas
    });
  }
  _osLigarForm('osPagForm', `/os/${os.id}/pagamento`, 'osPagSalvar', 'osPagMsg', ['forma_pagamento']);
  _osLigarForm('osConcForm', `/os/${os.id}/concluir`, 'osConcSalvar', 'osConcMsg', []);
}

/** Linhas (rótulo, HTML) de como pagar o fornecedor. Avisa se os dados mudaram depois da aprovação. */
function dadosPagamento(f, aprovadoEm) {
  if (!f) return [];
  const mudou = f.pagamento_alterado_em && aprovadoEm && f.pagamento_alterado_em > aprovadoEm;
  return [
    ['CNPJ ou CPF', esc(f.cnpj || '')],
    ['Método', f.forma_pagamento ? esc(f.forma_pagamento) : '<span class="cr-chip cr-chip-aviso">Falta no cadastro do fornecedor</span>'],
    ['Dados para pagar', esc(f.dados_pagamento || '')],
    ['Atenção', mudou ? `<span class="cr-chip cr-chip-erro">Dados de pagamento mudados depois da aprovação</span> por ${esc(f.pagamento_alterado_por.split('@')[0])} em ${_crBr(f.pagamento_alterado_em)}. Confirme com o fornecedor.` : ''],
  ];
}

// Alçada: cada pessoa aprova até o limite dela; sem limite, qualquer valor (o servidor confere de novo).
function _osPodeAprovar(valor) {
  const o = _os.opcoes;
  if (!o.podeAprovar) return false;
  return o.meuLimite == null || Number(valor) <= o.meuLimite;
}

// Formulário com anexo opcional (campo "arquivo"): foto reduzida, PDF como está.
function _osLigarForm(idForm, rota, idBtn, idMsg, obrigatorios, extras = () => ({}), aoSalvar = null) {
  const f = document.getElementById(idForm);
  if (!f) return;
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById(idMsg);
    const fd = new FormData(f);
    const dados = extras();
    for (const [k, v] of fd.entries()) if (k !== 'arquivo') dados[k] = v;
    const falta = obrigatorios.filter((k) => !String(dados[k] || '').trim());
    if (falta.length) { msg.innerHTML = '<div class="cr-msg erro">Preencha os campos obrigatórios (*).</div>'; return; }
    const arq = fd.get('arquivo');
    if (arq && arq.size) {
      try {
        let blob = arq; let tipo = (arq.type || '').toLowerCase();
        if (tipo.startsWith('image/')) { try { blob = await _crReduzirImagem(arq); tipo = 'image/jpeg'; } catch { /* envia original */ } }
        else if (tipo !== 'application/pdf') throw new Error('O anexo precisa ser foto ou PDF.');
        if (blob.size > 10 * 1024 * 1024) throw new Error('Anexo maior que 10 MB.');
        dados.arquivoBase64 = await _crBase64(blob);
        dados.arquivoTipo = tipo;
      } catch (err) { msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`; return; }
    }
    await _osAcao(rota, dados, document.getElementById(idBtn), msg, async () => { await aoSalvar?.(); return _osAbrir(_os.aberta); });
  });
}

async function _osAcao(rota, corpo, botao, msg, depois) {
  if (_os.ocupado) return;
  _os.ocupado = true;
  if (botao) botao.disabled = true;
  if (msg) msg.innerHTML = '';
  try {
    const r = await api(rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    _os.ocupado = false;
    if (depois) await depois(r);
  } catch (err) {
    if (msg) msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`;
    else alert(err.message);
    if (botao && document.body.contains(botao)) botao.disabled = false;
  } finally {
    _os.ocupado = false;
  }
}
