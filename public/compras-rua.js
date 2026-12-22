'use strict';

// ------------------------------------------------------------------ //
// ABA: Peças e serviços da rua
//
// Colaborador de campo lança, pelo celular, toda compra feita fora
// (peça, serviço, borracharia…) com a foto da nota. O setor de frota
// confere na lista. Link direto para o campo: /frota?aba=compras
//
// Usa moeda(), esc() e api() de frota.js. Rotas em server/lib/comprasRua.js.
// ------------------------------------------------------------------ //

const _cr = {
  opcoes: null,          // { veiculos, categorias, formasPagamento, podeConferir, hoje }
  sub: 'lancar',         // 'lancar' | 'lista'
  filtros: { status: 'a_conferir', placa: '', de: '', ate: '', meus: false },
  registros: [],
  arquivo: null,         // { base64, tipo, nome, tamanho, previewUrl }
  enviando: false,
  ultimo: null,          // último lançamento salvo (tela de sucesso)
};

const _CR_STATUS = {
  a_conferir: { rotulo: 'A conferir', classe: 'cr-chip-aviso' },
  conferido:  { rotulo: 'Conferido',  classe: 'cr-chip-ok' },
  recusado:   { rotulo: 'Recusado',   classe: 'cr-chip-erro' },
};

function _crBr(dia) { return dia ? String(dia).slice(0, 10).split('-').reverse().join('/') : ''; }

function _crEstilo() {
  if (document.getElementById('cr-estilo')) return;
  const st = document.createElement('style');
  st.id = 'cr-estilo';
  st.textContent = `
    .cr-wrap { max-width: 1100px; }
    .cr-abas { display: flex; gap: .4rem; margin-bottom: 1rem; flex-wrap: wrap; }
    .cr-aba { height: 36px; padding: 0 1rem; border-radius: 20px; border: 1px solid var(--linha-forte);
      background: var(--sup); color: var(--texto-2); font: 600 .85rem var(--f-texto); cursor: pointer; }
    .cr-aba.ativa { background: var(--laranja); border-color: var(--laranja); color: #1A0F02; }
    .cr-aba .cr-cont { display: inline-block; min-width: 1.3rem; margin-left: .35rem; padding: 0 .35rem; border-radius: 10px;
      background: rgba(0,0,0,.12); font-size: .75rem; }
    .cr-form { background: var(--sup); border: 1px solid var(--linha); border-radius: var(--raio); padding: 1.1rem; max-width: 640px; }
    .cr-intro { font-size: .85rem; color: var(--texto-2); margin: 0 0 1rem; }
    .cr-grade { display: grid; grid-template-columns: 1fr 1fr; gap: .8rem 1rem; }
    .cr-campo { display: flex; flex-direction: column; gap: .3rem; min-width: 0; }
    .cr-campo.cheio { grid-column: 1 / -1; }
    .cr-campo label { font: 600 .78rem var(--f-texto); color: var(--texto-2); }
    .cr-campo label .obr { color: var(--laranja-texto); }
    .cr-campo input, .cr-campo select, .cr-campo textarea {
      min-height: 44px; padding: .55rem .7rem; border: 1px solid var(--linha-forte); border-radius: var(--raio-p);
      background: var(--fundo); color: var(--texto); font: 1rem var(--f-texto); outline: none; width: 100%; }
    .cr-campo textarea { min-height: 80px; resize: vertical; }
    .cr-campo input:focus, .cr-campo select:focus, .cr-campo textarea:focus { border-color: var(--laranja); }
    .cr-ajuda { font-size: .75rem; color: var(--texto-3); }
    .cr-foto { border: 2px dashed var(--linha-forte); border-radius: var(--raio); padding: 1rem; text-align: center; cursor: pointer;
      color: var(--texto-2); background: var(--fundo); }
    .cr-foto:hover { border-color: var(--laranja); }
    .cr-foto img { max-width: 100%; max-height: 260px; border-radius: var(--raio-p); display: block; margin: 0 auto .5rem; }
    .cr-foto input { display: none; }
    .cr-botoes { display: flex; gap: .6rem; margin-top: 1.1rem; flex-wrap: wrap; }
    .cr-btn { min-height: 44px; padding: 0 1.2rem; border-radius: var(--raio-p); border: 1px solid var(--linha-forte);
      background: var(--sup); color: var(--texto); font: 600 .92rem var(--f-texto); cursor: pointer; }
    .cr-btn:hover { background: var(--sup-3); }
    .cr-btn.principal { background: var(--laranja); border-color: var(--laranja); color: #1A0F02; flex: 1; }
    .cr-btn.principal:hover { background: var(--laranja-hover); }
    .cr-btn:disabled { opacity: .55; cursor: not-allowed; }
    .cr-btn.peq { min-height: 30px; padding: 0 .65rem; font-size: .78rem; }
    .cr-msg { margin-top: .8rem; padding: .7rem .9rem; border-radius: var(--raio-p); font-size: .88rem; }
    .cr-msg.erro { background: var(--alerta-fundo); color: var(--alerta); }
    .cr-msg.ok { background: var(--ok-fundo); color: var(--ok); }
    .cr-sucesso { text-align: center; padding: 1.5rem 1rem; }
    .cr-sucesso .big { font-size: 2.4rem; line-height: 1; }
    .cr-sucesso h3 { font-family: var(--f-titulo); margin: .6rem 0 .3rem; }
    .cr-filtros { display: flex; flex-wrap: wrap; gap: .6rem; align-items: flex-end; margin-bottom: .9rem; }
    .cr-filtros .cr-campo input, .cr-filtros .cr-campo select { min-height: 34px; padding: .3rem .55rem; font-size: .85rem; }
    .cr-resumo { display: flex; gap: 1.2rem; flex-wrap: wrap; font-size: .85rem; color: var(--texto-2); margin-bottom: .7rem; }
    .cr-resumo b { color: var(--texto); }
    .cr-tabela { width: 100%; border-collapse: collapse; font-size: .84rem; }
    .cr-tabela th { text-align: left; font: 600 .75rem var(--f-texto); color: var(--texto-3); text-transform: uppercase;
      letter-spacing: .03em; padding: .5rem; border-bottom: 1px solid var(--linha-forte); white-space: nowrap; }
    .cr-tabela td { padding: .55rem .5rem; border-bottom: 1px solid var(--linha); vertical-align: top; }
    .cr-tabela td.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .cr-tabela .sub { color: var(--texto-3); font-size: .76rem; }
    .cr-acoes { display: flex; gap: .3rem; flex-wrap: wrap; }
    .cr-chip { display: inline-block; border-radius: 20px; padding: .12rem .55rem; font-size: .73rem; font-weight: 600; white-space: nowrap; }
    .cr-chip-ok { background: var(--ok-fundo); color: var(--ok); }
    .cr-chip-aviso { background: var(--aviso-fundo); color: var(--aviso); }
    .cr-chip-erro { background: var(--alerta-fundo); color: var(--alerta); }
    .cr-vazio { padding: 2rem 1rem; text-align: center; color: var(--texto-3); }
    @media (max-width: 640px) {
      .cr-grade { grid-template-columns: 1fr; }
      .cr-form { padding: .9rem; border-radius: 0; border-left: 0; border-right: 0; margin: 0 -1rem; }
      .cr-tabela thead { display: none; }
      .cr-tabela, .cr-tabela tbody, .cr-tabela tr, .cr-tabela td { display: block; width: 100%; }
      .cr-tabela tr { border: 1px solid var(--linha); border-radius: var(--raio); margin-bottom: .7rem; padding: .4rem .2rem; background: var(--sup); }
      .cr-tabela td { border: 0; padding: .25rem .6rem; }
      .cr-tabela td.num { text-align: left; font-weight: 600; }
    }
  `;
  document.head.appendChild(st);
}

// Dentro da aba Manutenção a tela fica na sub-aba "Compras da rua".
function _crAlvo() { return document.getElementById('manutSub') || document.getElementById('conteudo'); }

async function renderComprasRua() {
  _crEstilo();
  _cadEstilo();
  const el = _crAlvo();
  if (!_cr.opcoes) {
    el.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando…</div>';
    try {
      _cr.opcoes = await api('/compras-rua/opcoes');
    } catch (err) {
      el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`;
      return;
    }
  }
  _crDesenhar();
  if (_cr.sub === 'lista') _crCarregarLista();
  else _crAtualizarContador();
}

function _crDesenhar() {
  const el = _crAlvo();
  const conf = _cr.opcoes.podeConferir;
  el.innerHTML = `
    <div class="cr-wrap">
      <div class="cr-abas" role="tablist">
        <button class="cr-aba ${_cr.sub === 'lancar' ? 'ativa' : ''}" data-sub="lancar" role="tab">+ Lançar compra</button>
        <button class="cr-aba ${_cr.sub === 'lista' ? 'ativa' : ''}" data-sub="lista" role="tab">
          ${conf ? 'Lançamentos' : 'Meus lançamentos'}<span class="cr-cont" id="crCont" hidden></span>
        </button>
      </div>
      <div id="crCorpo"></div>
    </div>`;
  el.querySelectorAll('.cr-aba').forEach((b) => b.addEventListener('click', () => {
    _cr.sub = b.dataset.sub;
    _crDesenhar();
    if (_cr.sub === 'lista') _crCarregarLista();
    else _crAtualizarContador();
  }));
  if (_cr.sub === 'lancar') _crDesenharForm();
  else _crDesenharLista();
}

// ---------------- Formulário ----------------

function _crDesenharForm() {
  const corpo = document.getElementById('crCorpo');
  const o = _cr.opcoes;

  if (_cr.ultimo) {
    const u = _cr.ultimo;
    corpo.innerHTML = `
      <div class="cr-form cr-sucesso">
        <div class="big">✅</div>
        <h3>Compra registrada</h3>
        <p>${pedidoHtml(u.pedido_numero)}</p>
        <p class="cr-intro">${esc(veicTexto(u.placa))} · ${esc(u.fornecedor)} · <b>${moeda(u.valor)}</b><br>
          O setor de frota vai conferir. Obrigado por avisar!</p>
        <div class="cr-botoes" style="justify-content:center">
          <button class="cr-btn principal" id="crOutra" style="flex:0 1 260px">Lançar outra compra</button>
        </div>
      </div>`;
    document.getElementById('crOutra').addEventListener('click', () => { _cr.ultimo = null; _crDesenharForm(); });
    return;
  }

  const opcoesVeic = veicOpcoes(o.veiculos.map((v) => v.placa));
  const sel = (lista) => '<option value="">Escolha…</option>' + lista.map((x) => `<option>${esc(x)}</option>`).join('');

  corpo.innerHTML = `
    <form class="cr-form" id="crForm" novalidate>
      <p class="cr-intro">Comprou peça ou pagou serviço na rua? Lance aqui na hora, com a foto da nota.
        Assim a frota fica sabendo e o financeiro não é pego de surpresa.</p>
      <div class="cr-grade">
        <div class="cr-campo">
          <label for="crPlaca">Veículo (TAG ou placa) <span class="obr">*</span></label>
          <input id="crPlaca" name="placa" list="crPlacas" autocomplete="off" autocapitalize="characters" placeholder="Ex.: CAM07 ou SHF6D51" required>
          <datalist id="crPlacas">${opcoesVeic}</datalist>
          <span class="cr-ajuda" id="crVeicInfo"></span>
        </div>
        <div class="cr-campo">
          <label for="crData">Data da compra <span class="obr">*</span></label>
          <input id="crData" name="data_compra" type="date" max="${esc(o.hoje)}" value="${esc(o.hoje)}" required>
        </div>
        <div class="cr-campo">
          <label for="crCat">Categoria <span class="obr">*</span></label>
          <select id="crCat" name="categoria" required>${sel(o.categorias)}</select>
        </div>
        <div class="cr-campo">
          <label for="crKm">KM do veículo</label>
          <input id="crKm" name="km" type="number" inputmode="numeric" min="0" step="1" placeholder="Hodômetro">
        </div>
        <div class="cr-campo cheio">
          <label for="crDesc">O que foi comprado ou feito <span class="obr">*</span></label>
          <textarea id="crDesc" name="descricao" maxlength="1000" placeholder="Ex.: 2 lâmpadas do farol + mão de obra" required></textarea>
        </div>
        <div class="cr-campo">
          <label for="crForn">Fornecedor (onde comprou) <span class="obr">*</span></label>
          <input id="crForn" name="fornecedor" maxlength="150" placeholder="Nome da loja ou oficina" required>
        </div>
        <div class="cr-campo">
          <label for="crCidade">Cidade</label>
          <input id="crCidade" name="cidade" maxlength="80" placeholder="Ex.: Santarém">
        </div>
        <div class="cr-campo">
          <label for="crValor">Valor pago (R$) <span class="obr">*</span></label>
          <input id="crValor" name="valor" inputmode="decimal" placeholder="0,00" required>
        </div>
        <div class="cr-campo">
          <label for="crPag">Forma de pagamento <span class="obr">*</span></label>
          <select id="crPag" name="forma_pagamento" required>${sel(o.formasPagamento)}</select>
        </div>
        <div class="cr-campo">
          <label for="crNota">Nº da nota / cupom</label>
          <input id="crNota" name="numero_nota" maxlength="60" placeholder="Se tiver">
        </div>
        <div class="cr-campo cheio">
          <label>Foto da nota <span class="obr">*</span></label>
          <label class="cr-foto" id="crFotoArea">
            <input type="file" id="crArquivo" accept="image/*,application/pdf">
            <span id="crFotoTxt">📷 Toque para tirar a foto da nota (ou anexar PDF)</span>
          </label>
        </div>
      </div>
      <div id="crMsg"></div>
      <div class="cr-botoes">
        <button type="submit" class="cr-btn principal" id="crEnviar">Registrar compra</button>
      </div>
    </form>`;

  const inPlaca = document.getElementById('crPlaca');
  inPlaca.addEventListener('input', () => {
    inPlaca.value = inPlaca.value.toUpperCase();
    const { placa, erro } = veicResolver(inPlaca.value);
    const v = o.veiculos.find((x) => _vidChave(x.placa) === _vidChave(placa));
    document.getElementById('crVeicInfo').textContent = erro || (v
      ? [veicTexto(v.placa), v.setor, v.km ? `último KM ${Number(v.km).toLocaleString('pt-BR')}` : ''].filter(Boolean).join(' · ')
      : '');
  });
  document.getElementById('crArquivo').addEventListener('change', (e) => _crLerArquivo(e.target.files?.[0]));
  _crMostrarArquivo();
  document.getElementById('crForm').addEventListener('submit', (e) => { e.preventDefault(); _crEnviar(); });
}

function _crMostrarArquivo() {
  const txt = document.getElementById('crFotoTxt');
  const area = document.getElementById('crFotoArea');
  if (!txt || !area) return;
  area.querySelector('img')?.remove();
  const a = _cr.arquivo;
  if (!a) { txt.textContent = '📷 Toque para tirar a foto da nota (ou anexar PDF)'; return; }
  if (a.previewUrl) {
    const img = document.createElement('img');
    img.src = a.previewUrl; img.alt = 'Foto da nota';
    area.insertBefore(img, txt);
  }
  txt.textContent = `${a.tipo === 'application/pdf' ? '📄 ' : ''}${a.nome} (${(a.tamanho / 1024).toFixed(0)} KB) · toque para trocar`;
}

// Reduz a foto para no máx. 1600 px (JPEG): sobe rápido mesmo no 4G do campo.
function _crReduzirImagem(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 1600;
      const f = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * f); c.height = Math.round(img.height * f);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao preparar a foto.'))), 'image/jpeg', 0.82);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não consegui abrir a foto.')); };
    img.src = url;
  });
}

function _crBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
    r.readAsDataURL(blob);
  });
}

async function _crLerArquivo(file) {
  const msg = document.getElementById('crMsg');
  msg.innerHTML = '';
  if (!file) return;
  try {
    let blob = file; let tipo = (file.type || '').toLowerCase();
    if (tipo.startsWith('image/')) {
      try { blob = await _crReduzirImagem(file); tipo = 'image/jpeg'; }
      catch { /* formato que o navegador não abre (ex.: HEIC): envia o original */ }
    } else if (tipo !== 'application/pdf') {
      throw new Error('Envie uma foto ou um PDF.');
    }
    if (blob.size > 10 * 1024 * 1024) throw new Error('Arquivo maior que 10 MB.');
    if (_cr.arquivo?.previewUrl) URL.revokeObjectURL(_cr.arquivo.previewUrl);
    _cr.arquivo = {
      base64: await _crBase64(blob), tipo: tipo || 'image/jpeg', nome: file.name || 'nota', tamanho: blob.size,
      previewUrl: tipo.startsWith('image/') ? URL.createObjectURL(blob) : null,
    };
  } catch (err) {
    _cr.arquivo = null;
    msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`;
  }
  _crMostrarArquivo();
}

async function _crEnviar() {
  if (_cr.enviando) return;
  const f = document.getElementById('crForm');
  const msg = document.getElementById('crMsg');
  const btn = document.getElementById('crEnviar');
  const dados = Object.fromEntries(new FormData(f).entries());

  const faltando = [];
  if (!dados.placa?.trim()) faltando.push('veículo (TAG ou placa)');
  if (!dados.categoria) faltando.push('categoria');
  if (!dados.descricao?.trim()) faltando.push('o que foi comprado');
  if (!dados.fornecedor?.trim()) faltando.push('fornecedor');
  if (!dados.valor?.trim()) faltando.push('valor');
  if (!dados.forma_pagamento) faltando.push('forma de pagamento');
  if (!_cr.arquivo) faltando.push('foto da nota');
  if (faltando.length) {
    msg.innerHTML = `<div class="cr-msg erro">Falta preencher: ${esc(faltando.join(', '))}.</div>`;
    return;
  }
  const { placa, erro } = veicResolver(dados.placa);
  if (erro) { msg.innerHTML = `<div class="cr-msg erro">${esc(erro)}</div>`; return; }
  dados.placa = placa;
  const placaConhecida = _cr.opcoes.veiculos.some((v) => _vidChave(v.placa) === _vidChave(placa));
  if (!placaConhecida && !confirm(`${placa} não está na lista de veículos. Lançar mesmo assim?`)) return;

  _cr.enviando = true; btn.disabled = true; btn.textContent = 'Enviando…';
  try {
    const r = await api('/compras-rua', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...dados, arquivoBase64: _cr.arquivo.base64, arquivoTipo: _cr.arquivo.tipo }),
    });
    if (_cr.arquivo?.previewUrl) URL.revokeObjectURL(_cr.arquivo.previewUrl);
    _cr.arquivo = null;
    _cr.ultimo = r.registro;
    _crDesenharForm();
    _crAtualizarContador();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`;
  } finally {
    _cr.enviando = false;
    if (document.body.contains(btn)) { btn.disabled = false; btn.textContent = 'Registrar compra'; }
  }
}

// ---------------- Lista / conferência ----------------

function _crDesenharLista() {
  const corpo = document.getElementById('crCorpo');
  const fl = _cr.filtros;
  const conf = _cr.opcoes.podeConferir;
  corpo.innerHTML = `
    <div class="cr-filtros">
      <div class="cr-campo"><label>Situação</label>
        <select id="crFStatus">
          <option value="">Todas</option>
          ${Object.entries(_CR_STATUS).map(([k, v]) => `<option value="${k}" ${fl.status === k ? 'selected' : ''}>${v.rotulo}</option>`).join('')}
        </select></div>
      <div class="cr-campo"><label>TAG ou placa</label><input id="crFPlaca" value="${esc(fl.placa ? veicCodigo(fl.placa) : '')}" placeholder="Todas" size="9"></div>
      <div class="cr-campo"><label>De</label><input id="crFDe" type="date" value="${esc(fl.de)}"></div>
      <div class="cr-campo"><label>Até</label><input id="crFAte" type="date" value="${esc(fl.ate)}"></div>
      ${conf ? `<div class="cr-campo"><label>&nbsp;</label><label style="display:flex;gap:.35rem;align-items:center;font-weight:500;min-height:34px">
        <input type="checkbox" id="crFMeus" ${fl.meus ? 'checked' : ''} style="min-height:0;width:auto"> Só os meus</label></div>` : ''}
      <button class="cr-btn peq" id="crFAplicar" style="min-height:34px">Filtrar</button>
    </div>
    <div id="crLista"><div class="estado-global"><span class="spinner"></span> Carregando…</div></div>`;
  const aplicar = () => {
    fl.status = document.getElementById('crFStatus').value;
    const veic = veicResolver(document.getElementById('crFPlaca').value);
    if (veic.erro) { alert(veic.erro); return; }
    fl.placa = veic.placa;
    fl.de = document.getElementById('crFDe').value;
    fl.ate = document.getElementById('crFAte').value;
    fl.meus = !!document.getElementById('crFMeus')?.checked;
    _crCarregarLista();
  };
  document.getElementById('crFAplicar').addEventListener('click', aplicar);
  document.getElementById('crFStatus').addEventListener('change', aplicar);
}

async function _crCarregarLista() {
  const alvo = document.getElementById('crLista');
  if (!alvo) return;
  const fl = _cr.filtros;
  const qs = new URLSearchParams();
  if (fl.status) qs.set('status', fl.status);
  if (fl.placa) qs.set('placa', fl.placa);
  if (fl.de) qs.set('de', fl.de);
  if (fl.ate) qs.set('ate', fl.ate);
  if (fl.meus) qs.set('meus', '1');
  try {
    const r = await api('/compras-rua?' + qs.toString());
    _cr.registros = r.registros || [];
    _crTabela();
  } catch (err) {
    alvo.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`;
  }
  _crAtualizarContador();
}

function _crTabela() {
  const alvo = document.getElementById('crLista');
  if (!alvo) return;
  const regs = _cr.registros;
  const conf = _cr.opcoes.podeConferir;
  if (!regs.length) { alvo.innerHTML = '<div class="cr-vazio">Nenhum lançamento encontrado com esses filtros.</div>'; return; }
  const total = regs.reduce((s, x) => s + Number(x.valor || 0), 0);
  const aConferir = regs.filter((x) => x.status === 'a_conferir');
  alvo.innerHTML = `
    <div class="cr-resumo">
      <span><b>${regs.length}</b> lançamento(s)</span>
      <span>Total <b>${moeda(total)}</b></span>
      ${aConferir.length ? `<span>A conferir <b>${aConferir.length}</b> · ${moeda(aConferir.reduce((s, x) => s + Number(x.valor || 0), 0))}</span>` : ''}
    </div>
    <div class="tabela-wrap">
    <table class="cr-tabela">
      <thead><tr>
        <th>Data</th><th>Veículo</th><th>O que foi comprado</th><th>Fornecedor</th><th>Pagamento</th>
        <th style="text-align:right">Valor</th><th>Situação</th><th></th>
      </tr></thead>
      <tbody>${regs.map((x) => {
        const st = _CR_STATUS[x.status] || { rotulo: x.status, classe: '' };
        const acoes = [`<a class="cr-btn peq" href="/api/frota/compras-rua/${x.id}/nota" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;text-decoration:none">Nota</a>`];
        if (conf && x.status === 'a_conferir') {
          acoes.push(`<button class="cr-btn peq" data-acao="conferido" data-id="${x.id}">✔ Conferir</button>`);
          acoes.push(`<button class="cr-btn peq" data-acao="recusado" data-id="${x.id}">Recusar</button>`);
        } else if (conf) {
          acoes.push(`<button class="cr-btn peq" data-acao="a_conferir" data-id="${x.id}">Reabrir</button>`);
        }
        return `<tr>
          <td>${_crBr(x.data_compra)}<div class="sub">pedido ${esc(x.pedido_numero)}</div><div class="sub">por ${esc(x.criado_por_nome || x.criado_por_email)}</div></td>
          <td>${veicHtml(x.placa)}${x.km ? `<div class="sub">KM ${Number(x.km).toLocaleString('pt-BR')}</div>` : ''}</td>
          <td>${esc(x.descricao)}<div class="sub">${esc(x.categoria)}${x.numero_nota ? ` · nota ${esc(x.numero_nota)}` : ''}</div></td>
          <td>${esc(x.fornecedor)}${x.cidade ? `<div class="sub">${esc(x.cidade)}</div>` : ''}</td>
          <td>${esc(x.forma_pagamento)}</td>
          <td class="num">${moeda(x.valor)}</td>
          <td><span class="cr-chip ${st.classe}">${esc(st.rotulo)}</span>
            ${x.obs_conferencia ? `<div class="sub">${esc(x.obs_conferencia)}</div>` : ''}
            ${x.conferido_por ? `<div class="sub">${esc(x.conferido_por.split('@')[0])} · ${_crBr(x.conferido_em)}</div>` : ''}</td>
          <td><div class="cr-acoes">${acoes.join('')}</div></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>`;
  alvo.querySelectorAll('button[data-acao]').forEach((b) => b.addEventListener('click', () => _crConferir(b.dataset.id, b.dataset.acao, b)));
}

async function _crConferir(id, status, btn) {
  let obs = '';
  if (status === 'recusado') {
    obs = prompt('Motivo da recusa (ex.: compra duplicada, nota ilegível):') || '';
    if (!obs.trim()) return;
  }
  btn.disabled = true;
  try {
    const r = await api(`/compras-rua/${id}/conferir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, obs }),
    });
    const i = _cr.registros.findIndex((x) => String(x.id) === String(id));
    if (i >= 0) _cr.registros[i] = r.registro;
    _crTabela();
    _crAtualizarContador();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
  }
}

// Mostra quantos lançamentos estão "a conferir" no botão da lista.
async function _crAtualizarContador() {
  const el = document.getElementById('crCont');
  if (!el) return;
  try {
    const r = await api('/compras-rua?status=a_conferir');
    const n = (r.registros || []).length;
    el.textContent = n;
    el.hidden = n === 0;
  } catch { el.hidden = true; }
}
