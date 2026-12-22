'use strict';

// ------------------------------------------------------------------ //
// Tela "Cadastros" (fornecedores, peças, obras, regra de cotações) e a
// sub-aba "Rateio por obra" da Manutenção.
// Endereço: /frota?aba=cadastros&c=<fornecedores|pecas|obras|regras>
// Usa moeda(), esc(), api() de frota.js e o estilo cr-*/os-*.
// Também traz as linhas de peças e de obras usadas no formulário da OS.
// Rotas em server/lib/cadastros.js.
// ------------------------------------------------------------------ //

const _CAD_SUBS = [
  { id: 'fornecedores', rotulo: 'Fornecedores' },
  { id: 'pecas', rotulo: 'Peças' },
  { id: 'obras', rotulo: 'Obras' },
  { id: 'regras', rotulo: 'Regra de cotações' },
];
const _cad = { sub: null, busca: '' };

/** Texto dentro de atributo HTML (esc() não troca aspas). */
const _cadAtr = (s) => esc(s).replace(/"/g, '&quot;');
const _cadNorm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const _cadNum = (v) => (v == null ? '' : String(v).replace('.', ','));
const _cadPost = (rota, corpo = {}) => api(rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
const _cadAlvo = () => document.getElementById('cadCorpo');
/** Número brasileiro digitado ("1.234,56") ou null. */
function _cadLer(v) {
  let t = String(v ?? '').replace(/[R$\s]/g, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (!/^\d+\.\d{1,2}$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function _cadEstilo() {
  _crEstilo(); _osEstilo();
  if (document.getElementById('cad-estilo')) return;
  const st = document.createElement('style');
  st.id = 'cad-estilo';
  st.textContent = `
    .cad-linhas { display: flex; flex-direction: column; gap: .4rem; }
    .cad-linha { display: grid; gap: .4rem; align-items: center; }
    .cad-linha.peca { grid-template-columns: minmax(0, 1fr) 80px 36px; }
    .cad-linha.peca.preco { grid-template-columns: minmax(0, 1fr) 70px 110px 36px; }
    .cad-linha.obra { grid-template-columns: minmax(0, 1fr) 90px 36px; }
    .cad-linha .cr-btn { padding: 0; min-height: 44px; }
    .cad-cab { font: 600 .72rem var(--f-texto); color: var(--texto-3); }
    .cad-check { display: flex; gap: .5rem; align-items: center; font: 500 .88rem var(--f-texto) !important; cursor: pointer; }
    .cad-check input { width: auto; min-height: 0; }
    .pedido { font-variant-numeric: tabular-nums; font-weight: 700; letter-spacing: .03em; }
    .pedido-copiar { border: 1px solid var(--linha-forte); background: var(--sup-2); color: var(--texto); border-radius: var(--raio-p);
      padding: .2rem .6rem; font: 700 .85rem var(--f-texto); font-variant-numeric: tabular-nums; cursor: pointer; }
    .pedido-copiar:hover { border-color: var(--laranja); }
    .cad-sug { display: flex; gap: .6rem; align-items: center; padding: .45rem 0; border-bottom: 1px solid var(--linha); flex-wrap: wrap; font-size: .86rem; }
    .cad-sug .f { flex: 1; min-width: 180px; }
    .cad-regra { display: grid; grid-template-columns: minmax(0, 1fr) 130px 36px; gap: .5rem; align-items: center; margin-bottom: .5rem; }
    .cad-inativo td { opacity: .55; }
    .cr-campo[hidden], .cad-linha [hidden], .cr-btn[hidden] { display: none !important; }
  `;
  document.head.appendChild(st);
}

// ---------------- Pedido de 9 dígitos ----------------

function pedidoHtml(n) {
  return `<button type="button" class="pedido-copiar" data-copiar="${_cadAtr(n)}" title="Copiar o número do pedido">Pedido ${esc(n)} ⧉</button>`;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copiar]');
  if (!b) return;
  e.stopPropagation();
  const antes = b.textContent;
  try { await navigator.clipboard.writeText(b.dataset.copiar); b.textContent = 'Copiado ✔'; }
  catch { prompt('Copie o número:', b.dataset.copiar); }
  setTimeout(() => { b.textContent = antes; }, 1500);
});

/** "440000001 (60%), 440000002 (40%)" — aceita a OS (sem_obra) e o item da fila (semObra). */
function obrasTexto(o) {
  if (o.obras?.length) return o.obras.map((x) => (o.obras.length > 1 ? `${x.numero} (${_cadNum(x.percentual)}%)` : x.numero)).join(', ');
  return (o.sem_obra ?? o.semObra) ? `Sem obra · ${o.centro_custo ?? o.centroCusto ?? ''}` : 'A definir';
}

// ---------------- Linhas de peças (abertura da OS e cotação) ----------------

/** Monta linhas de peça editáveis em `el`. Devolve { ler, definir }. */
function linhasPecas(el, { iniciais = [], nomes = [], precos = false, aoMudar = () => {} } = {}) {
  _cadEstilo();
  const idLista = `pecas-${el.id}`;
  el.innerHTML = `
    <datalist id="${idLista}">${nomes.map((n) => `<option value="${_cadAtr(n)}">`).join('')}</datalist>
    <div class="cad-linhas"></div>
    <button type="button" class="cr-btn peq" style="margin-top:.4rem;align-self:flex-start">+ Peça ou serviço</button>`;
  const caixa = el.querySelector('.cad-linhas');
  const incluir = (p = {}) => {
    const l = document.createElement('div');
    l.className = `cad-linha peca ${precos ? 'preco' : ''}`;
    l.innerHTML = `
      <input data-k="nome" list="${idLista}" maxlength="150" placeholder="Ex.: Filtro de óleo" aria-label="Peça ou serviço" value="${_cadAtr(p.nome || '')}">
      <input data-k="quantidade" inputmode="decimal" aria-label="Quantidade" value="${_cadAtr(_cadNum(p.quantidade ?? 1))}">
      ${precos ? `<input data-k="valor_unitario" inputmode="decimal" placeholder="R$ unid." aria-label="Preço unitário" value="${_cadAtr(_cadNum(p.valor_unitario))}">` : ''}
      <button type="button" class="cr-btn peq" aria-label="Tirar">✕</button>`;
    l.querySelector('button').addEventListener('click', () => { l.remove(); aoMudar(); });
    l.addEventListener('input', aoMudar);
    caixa.appendChild(l);
  };
  const definir = (lista) => { caixa.innerHTML = ''; (lista.length ? lista : [{}]).forEach(incluir); aoMudar(); };
  el.querySelector(':scope > button').addEventListener('click', () => incluir());
  definir(iniciais);
  return {
    definir,
    ler: () => [...caixa.children].map((l) => Object.fromEntries([...l.querySelectorAll('[data-k]')].map((i) => [i.dataset.k, i.value.trim()]))).filter((p) => p.nome),
  };
}

// ---------------- Linhas de obras (abertura da OS) ----------------

/** Obras da OS com a parte de cada uma. Uma obra só = 100%, sem perguntar. */
function linhasObras(el, { iniciais = [], obras = [] } = {}) {
  _cadEstilo();
  el.innerHTML = `
    <datalist id="obrasLista">${obras.map((o) => `<option value="${_cadAtr(o.numero)}">${esc([o.municipio, o.descricao].filter(Boolean).join(' · '))}</option>`).join('')}</datalist>
    <div class="cad-linhas"></div>
    <span class="cr-ajuda" id="obrasInfo"></span>
    <button type="button" class="cr-btn peq" style="margin-top:.4rem;align-self:flex-start">+ Dividir com outra obra</button>`;
  const caixa = el.querySelector('.cad-linhas');
  const info = el.querySelector('#obrasInfo');
  const mostrar = () => {
    const varias = caixa.children.length > 1;
    let soma = 0; const nomes = [];
    for (const l of caixa.children) {
      const pct = l.querySelector('[data-k="percentual"]');
      pct.hidden = !varias;
      l.querySelector('button').hidden = !varias;
      l.style.gridTemplateColumns = varias ? '' : 'minmax(0,1fr)';
      soma += _cadLer(pct.value) || 0;
      const n = l.querySelector('[data-k="numero"]').value.trim();
      const o = obras.find((x) => x.numero === n);
      if (o) nomes.push(`${n}: ${[o.municipio, o.descricao].filter(Boolean).join(' · ') || 'sem descrição'}`);
      else if (n) nomes.push(`${n}: não está entre as obras ativas`);
    }
    soma = Math.round(soma * 100) / 100;
    info.textContent = [...nomes, varias ? (soma ? `soma ${_cadNum(soma)}%${soma === 100 ? '' : ' (precisa dar 100%)'}` : 'sem %, divide por igual') : ''].filter(Boolean).join(' | ');
  };
  const incluir = (o = {}) => {
    const l = document.createElement('div');
    l.className = 'cad-linha obra';
    l.innerHTML = `
      <input data-k="numero" list="obrasLista" inputmode="numeric" maxlength="12" autocomplete="off" placeholder="Número da obra (ex.: 440000001)" aria-label="Número da obra" value="${_cadAtr(o.numero || '')}">
      <input data-k="percentual" inputmode="decimal" placeholder="%" aria-label="Parte da obra em %" value="${_cadAtr(_cadNum(o.percentual))}">
      <button type="button" class="cr-btn peq" aria-label="Tirar">✕</button>`;
    l.querySelector('button').addEventListener('click', () => {
      l.remove();
      if (caixa.children.length === 1) caixa.querySelector('[data-k="percentual"]').value = '';
      mostrar();
    });
    l.addEventListener('input', mostrar);
    caixa.appendChild(l);
  };
  (iniciais.length ? iniciais : [{}]).forEach(incluir);
  if (caixa.children.length === 1) caixa.querySelector('[data-k="percentual"]').value = '';
  mostrar();
  el.querySelector(':scope > button').addEventListener('click', () => { incluir(); mostrar(); });
  return { ler: () => [...caixa.children].map((l) => ({ numero: l.querySelector('[data-k="numero"]').value.trim(), percentual: l.querySelector('[data-k="percentual"]').value.trim() })).filter((o) => o.numero) };
}

// ---------------- Tela Cadastros ----------------

function renderCadastros() {
  _cadEstilo();
  const pedida = new URLSearchParams(location.search).get('c');
  _cad.sub ||= _CAD_SUBS.some((s) => s.id === pedida) ? pedida : 'fornecedores';
  document.getElementById('conteudo').innerHTML = `
    <div class="cr-abas os-subabas" role="tablist">
      ${_CAD_SUBS.map((s) => `<button class="cr-aba ${s.id === _cad.sub ? 'ativa' : ''}" data-cad="${s.id}" role="tab">${s.rotulo}</button>`).join('')}
    </div>
    <div id="cadCorpo"></div>`;
  document.querySelectorAll('[data-cad]').forEach((b) => b.addEventListener('click', () => { _cad.sub = b.dataset.cad; _cad.busca = ''; renderCadastros(); }));
  history.replaceState(null, '', `/frota?aba=cadastros&c=${_cad.sub}`);
  _os.opcoes = null; // o que mudar aqui aparece na próxima OS
  ({ fornecedores: _cadFornecedores, pecas: _cadPecas, obras: _cadObras, regras: _cadRegras })[_cad.sub]();
}

async function _cadCarregar(rota) {
  const sub = _cad.sub;
  _cadAlvo().innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando…</div>';
  try {
    const d = await api(rota);
    return abaAtiva === 'cadastros' && _cad.sub === sub && _cadAlvo() ? d : null; // trocou de tela enquanto carregava
  } catch (err) {
    if (_cadAlvo()) _cadAlvo().innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`;
    return null;
  }
}

/** Lista com busca. `linha(item)` devolve a <tr>; `textoBusca(item)` o que a busca olha. */
function _cadLista({ titulo, botoes = '', ajuda = '', itens, colunas, linha, textoBusca, vazio, aoDesenhar }) {
  _cadAlvo().innerHTML = `
    <div class="os-topo"><h3>${titulo} (${itens.length})</h3><span style="flex:1"></span>${botoes}</div>
    ${ajuda ? `<p class="cr-intro">${ajuda}</p>` : ''}
    <div id="cadMsg"></div>
    <div class="cr-filtros"><div class="cr-campo" style="flex:1;max-width:420px"><label for="cadBusca">Procurar</label><input id="cadBusca" value="${_cadAtr(_cad.busca)}"></div></div>
    <div id="cadTabela"></div>`;
  const desenhar = () => {
    const b = _cadNorm(_cad.busca).trim();
    const achados = itens.filter((i) => !b || _cadNorm(textoBusca(i)).includes(b));
    document.getElementById('cadTabela').innerHTML = achados.length
      ? `<div class="tabela-wrap"><table class="cr-tabela"><thead><tr>${colunas.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${achados.map(linha).join('')}</tbody></table></div>`
      : `<div class="cr-vazio">${itens.length ? 'Nada encontrado com essa busca.' : vazio}</div>`;
    aoDesenhar?.();
  };
  document.getElementById('cadBusca').addEventListener('input', (e) => { _cad.busca = e.target.value; desenhar(); });
  desenhar();
}

const _cadMsg = (texto, tipo = 'ok') => { const m = document.getElementById('cadMsg'); if (m) m.innerHTML = texto ? `<div class="cr-msg ${tipo}" role="status" style="margin:0 0 .8rem">${esc(texto)}</div>` : ''; };

/** Liga um formulário: envia os campos, mostra o erro nele mesmo e chama `depois`. */
function _cadForm(form, rota, ler, depois) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = form.querySelector('[type=submit]');
    b.disabled = true; _cadMsg('');
    try { await depois(await _cadPost(rota, ler(form))); }
    catch (err) { _cadMsg(err.message, 'erro'); b.disabled = false; }
  });
}
const _cadCampos = (form) => ({
  ...Object.fromEntries(new FormData(form).entries()),
  ...Object.fromEntries([...form.querySelectorAll('input[type=checkbox][name]')].map((i) => [i.name, i.checked])),
});

// ---- Fornecedores ----
async function _cadFornecedores(aviso) {
  const d = await _cadCarregar('/cadastros/fornecedores');
  if (!d) return;
  _cad.metodos = d.metodos;
  _cadLista({
    titulo: 'Fornecedores', itens: d.fornecedores,
    botoes: '<button class="cr-btn principal" id="cadNovo" style="flex:0 0 auto">+ Novo fornecedor</button>',
    ajuda: 'Quem entra numa cotação é guardado aqui sozinho. Complete o método de pagamento: ele vai pronto no pedido ao financeiro.',
    colunas: ['Fornecedor', 'Cidade', 'Pagamento', 'Peças', ''],
    textoBusca: (f) => [f.nome, f.cnpj, f.cidade].join(' '),
    vazio: 'Nenhum fornecedor ainda.',
    linha: (f) => `<tr class="os-linha ${f.ativo ? '' : 'cad-inativo'}" data-forn="${f.id}">
      <td><b>${esc(f.nome)}</b>${f.cnpj ? `<div class="sub">${esc(f.cnpj)}</div>` : ''}${f.ativo ? '' : '<div class="sub">inativo</div>'}</td>
      <td>${esc(f.cidade || '—')}</td>
      <td>${f.forma_pagamento ? `${esc(f.forma_pagamento)}${f.prazo_pagamento_dias != null ? `<div class="sub">${f.prazo_pagamento_dias} dia(s)</div>` : ''}` : '<span class="cr-chip cr-chip-aviso">Falta o método</span>'}</td>
      <td>${f.pecas}</td><td><button class="cr-btn peq">Abrir</button></td></tr>`,
    aoDesenhar: () => document.querySelectorAll('[data-forn]').forEach((tr) => tr.addEventListener('click', () => _cadFornecedor(tr.dataset.forn))),
  });
  document.getElementById('cadNovo').addEventListener('click', () => _cadFornecedor(null));
  if (aviso) _cadMsg(aviso);
}

async function _cadFornecedor(id, aviso) {
  const d = id ? await _cadCarregar(`/cadastros/fornecedores/${id}`) : { fornecedor: { ativo: true }, pecas: [], cotacoes: [] };
  if (!d) return;
  const f = d.fornecedor;
  const campo = (rotulo, nome, extra = '') => `<div class="cr-campo"><label for="cf_${nome}">${rotulo}</label><input id="cf_${nome}" name="${nome}" value="${_cadAtr(f[nome] ?? '')}" ${extra}></div>`;
  _cadAlvo().innerHTML = `
    <div class="os-topo"><button class="cr-btn peq" id="cadVoltar">← Fornecedores</button><h3>${esc(f.nome || 'Novo fornecedor')}</h3></div>
    <div id="cadMsg"></div>
    <div class="os-blocos">
      <form class="os-bloco ${id ? '' : 'cheio'}" id="cadForm" novalidate><h4>Dados</h4><div class="cr-grade">
        <div class="cr-campo cheio"><label for="cf_nome">Nome <span class="obr">*</span></label><input id="cf_nome" name="nome" maxlength="150" value="${_cadAtr(f.nome || '')}"></div>
        ${campo('CNPJ ou CPF', 'cnpj', 'maxlength="20"')}${campo('Cidade', 'cidade', 'maxlength="80"')}
        ${campo('Telefone', 'telefone', 'maxlength="40"')}${campo('E-mail', 'email', 'maxlength="150" type="email"')}
        <div class="cr-campo"><label for="cf_forma">Método de pagamento</label><select id="cf_forma" name="forma_pagamento"><option value="">Escolha…</option>
          ${_cad.metodos.map((m) => `<option ${m === f.forma_pagamento ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></div>
        ${campo('Prazo para pagar (dias)', 'prazo_pagamento_dias', 'type="number" min="0" max="365" inputmode="numeric" placeholder="0 = à vista"')}
        <div class="cr-campo cheio"><label for="cf_dados">Dados para pagar</label><textarea id="cf_dados" name="dados_pagamento" maxlength="500" placeholder="Chave Pix, ou banco, agência e conta">${esc(f.dados_pagamento || '')}</textarea>
          ${f.pagamento_alterado_por ? `<span class="cr-ajuda">Pagamento alterado por ${esc(f.pagamento_alterado_por.split('@')[0])} em ${_crBr(f.pagamento_alterado_em)}</span>` : ''}</div>
        <div class="cr-campo cheio"><label for="cf_obs">Observação</label><input id="cf_obs" name="obs" maxlength="1000" value="${_cadAtr(f.obs || '')}"></div>
        <label class="cad-check"><input type="checkbox" name="ativo" ${f.ativo ? 'checked' : ''}> Ativo (aparece nas cotações)</label>
      </div><div class="cr-botoes"><button class="cr-btn principal" type="submit">Salvar</button></div></form>
      ${id ? `<div class="os-bloco"><h4>O que se compra dele (${d.pecas.length})</h4>
        ${d.pecas.map((p) => `<div class="cad-sug"><div class="f">${esc(p.peca.nome)}</div>
          <div>${p.ultimo_preco != null ? `${moeda(p.ultimo_preco)} <span class="cr-ajuda">em ${_crBr(p.ultimo_em)}</span>` : '<span class="cr-ajuda">sem preço</span>'}</div>
          <button class="cr-btn peq" data-tirar="${p.peca_id}" title="Tirar da lista">✕</button></div>`).join('') || '<div class="cr-ajuda">Nada ainda. As peças das cotações entram aqui sozinhas.</div>'}
        <form id="cadPecaForm" class="cad-linha" style="grid-template-columns:minmax(0,1fr) 110px auto;margin-top:.7rem" novalidate>
          <div class="cr-campo"><input name="nome" maxlength="150" placeholder="Peça ou serviço" aria-label="Peça ou serviço"></div>
          <div class="cr-campo"><input name="preco" inputmode="decimal" placeholder="R$" aria-label="Preço"></div>
          <button class="cr-btn" type="submit" style="padding:0 .8rem">Incluir</button></form></div>
      <div class="os-bloco cheio"><h4>Últimas cotações</h4>
        ${d.cotacoes.map((c) => `<div class="cad-sug"><div class="f"><a href="/frota?aba=manutencao&sub=os&os=${c.os_id}">${esc(c.numero)}</a> · ${esc(veicCurto(c.placa))} <span class="cr-ajuda">${_crBr(c.em)}</span></div>
          ${c.aprovada ? '<span class="cr-chip cr-chip-ok">Aprovada</span>' : ''}<b>${moeda(c.valor)}</b></div>`).join('') || '<div class="cr-ajuda">Nenhuma cotação ainda.</div>'}</div>` : ''}
    </div>`;
  if (aviso) _cadMsg(aviso);
  document.getElementById('cadVoltar').addEventListener('click', () => _cadFornecedores());
  _cadForm(document.getElementById('cadForm'), `/cadastros/fornecedores${id ? `/${id}` : ''}`, _cadCampos, (r) => _cadFornecedor(r.fornecedor.id, 'Fornecedor salvo.'));
  if (!id) return;
  _cadForm(document.getElementById('cadPecaForm'), `/cadastros/fornecedores/${id}/pecas`, _cadCampos, () => _cadFornecedor(id));
  document.querySelectorAll('[data-tirar]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Tirar esta peça da lista do fornecedor?')) return;
    try { await _cadPost(`/cadastros/fornecedores/${id}/pecas/${b.dataset.tirar}/remover`); _cadFornecedor(id); }
    catch (err) { _cadMsg(err.message, 'erro'); }
  }));
}

// ---- Peças ----
async function _cadPecas(aviso) {
  const d = await _cadCarregar('/cadastros/pecas');
  if (!d) return;
  _cadLista({
    titulo: 'Peças e serviços', itens: d.pecas,
    botoes: '<button class="cr-btn principal" id="cadNovo" style="flex:0 0 auto">+ Nova peça</button>',
    ajuda: 'Toda peça pedida numa OS ou cotada fica guardada aqui, com quem vende e o último preço.',
    colunas: ['Peça ou serviço', 'Quem vende (último preço)', ''],
    textoBusca: (p) => [p.nome, ...p.fornecedores.map((f) => f.nome)].join(' '),
    vazio: 'Nenhuma peça ainda.',
    linha: (p) => `<tr class="${p.ativo ? '' : 'cad-inativo'}"><td><b>${esc(p.nome)}</b>${p.unidade ? ` <span class="sub">(${esc(p.unidade)})</span>` : ''}${p.ativo ? '' : '<div class="sub">inativa</div>'}</td>
      <td>${p.fornecedores.map((f) => `${esc(f.nome)}${f.preco != null ? ` · <b>${moeda(f.preco)}</b> <span class="sub">${_crBr(f.em)}</span>` : ''}`).join('<br>') || '—'}</td>
      <td><button class="cr-btn peq" data-peca="${p.id}">Editar</button></td></tr>`,
    aoDesenhar: () => document.querySelectorAll('[data-peca]').forEach((b) => b.addEventListener('click', () => _cadPeca(d.pecas.find((p) => String(p.id) === b.dataset.peca)))),
  });
  document.getElementById('cadNovo').addEventListener('click', () => _cadPeca({ ativo: true }));
  if (aviso) _cadMsg(aviso);
}
function _cadPeca(p) {
  _cadAlvo().innerHTML = `
    <div class="os-topo"><button class="cr-btn peq" id="cadVoltar">← Peças</button><h3>${p.id ? 'Editar peça' : 'Nova peça'}</h3></div><div id="cadMsg"></div>
    <form class="cr-form" id="cadForm" novalidate><div class="cr-grade">
      <div class="cr-campo cheio"><label for="cp_nome">Nome <span class="obr">*</span></label><input id="cp_nome" name="nome" maxlength="150" value="${_cadAtr(p.nome || '')}"></div>
      <div class="cr-campo"><label for="cp_un">Unidade</label><input id="cp_un" name="unidade" maxlength="20" placeholder="un, litro, par" value="${_cadAtr(p.unidade || '')}"></div>
      <div class="cr-campo"><label for="cp_obs">Observação</label><input id="cp_obs" name="obs" maxlength="500" value="${_cadAtr(p.obs || '')}"></div>
      <label class="cad-check"><input type="checkbox" name="ativo" ${p.ativo ? 'checked' : ''}> Ativa</label>
    </div><div class="cr-botoes"><button class="cr-btn principal" type="submit">Salvar</button></div></form>`;
  document.getElementById('cadVoltar').addEventListener('click', () => _cadPecas());
  _cadForm(document.getElementById('cadForm'), `/cadastros/pecas${p.id ? `/${p.id}` : ''}`, _cadCampos, () => _cadPecas('Peça salva.'));
}

// ---- Obras ----
async function _cadObras(aviso) {
  const d = await _cadCarregar('/cadastros/obras');
  if (!d) return;
  _cadLista({
    titulo: 'Obras', itens: d.obras,
    botoes: `<button class="cr-btn" id="cadImportar">Atualizar pela planilha</button><input type="file" id="cadArquivo" accept=".xlsx,.xls,.xlsm" hidden>
      <button class="cr-btn principal" id="cadNovo" style="flex:0 0 auto">+ Nova obra</button>`,
    ajuda: 'Só as obras ativas aparecem ao abrir a OS. “Atualizar pela planilha” lê o Planejador de Obras da operação (colunas Nota, Descrição da obra, Município e Situação obra) e não apaga nada.',
    colunas: ['Obra', 'Descrição', 'Município', 'Situação', ''],
    textoBusca: (o) => [o.numero, o.descricao, o.municipio, o.situacao].join(' '),
    vazio: 'Nenhuma obra ainda. Use “Atualizar pela planilha”.',
    linha: (o) => `<tr class="${o.ativa ? '' : 'cad-inativo'}"><td><b class="pedido">${esc(o.numero)}</b></td><td>${esc(o.descricao || '—')}${o.tipo ? `<div class="sub">${esc(o.tipo)}</div>` : ''}</td><td>${esc(o.municipio || '—')}</td>
      <td>${o.ativa ? '<span class="cr-chip cr-chip-ok">Ativa</span>' : '<span class="cr-chip">Inativa</span>'}${o.situacao ? `<div class="sub">${esc(o.situacao)}</div>` : ''}</td>
      <td><button class="cr-btn peq" data-obra="${_cadAtr(o.numero)}">Editar</button></td></tr>`,
    aoDesenhar: () => document.querySelectorAll('[data-obra]').forEach((b) => b.addEventListener('click', () => _cadObra(d.obras.find((o) => o.numero === b.dataset.obra)))),
  });
  document.getElementById('cadNovo').addEventListener('click', () => _cadObra({ ativa: true }));
  const arq = document.getElementById('cadArquivo');
  const bot = document.getElementById('cadImportar');
  bot.addEventListener('click', () => arq.click());
  arq.addEventListener('change', async () => {
    if (!arq.files[0]) return;
    bot.disabled = true; _cadMsg('Lendo a planilha…');
    try {
      if (arq.files[0].size > 10 * 1024 * 1024) throw new Error('Planilha maior que 10 MB.');
      const r = await _cadPost('/cadastros/obras/importar', { arquivoBase64: await _crBase64(arq.files[0]) });
      _cadObras(`Planilha lida: ${r.novas} obra(s) nova(s), ${r.atualizadas} atualizada(s), ${r.ativas} ativa(s).`);
    } catch (err) { _cadMsg(err.message, 'erro'); bot.disabled = false; arq.value = ''; }
  });
  if (aviso) _cadMsg(aviso);
}
function _cadObra(o) {
  _cadAlvo().innerHTML = `
    <div class="os-topo"><button class="cr-btn peq" id="cadVoltar">← Obras</button><h3>${o.numero ? `Obra ${esc(o.numero)}` : 'Nova obra'}</h3></div><div id="cadMsg"></div>
    <form class="cr-form" id="cadForm" novalidate><div class="cr-grade">
      <div class="cr-campo"><label for="co_n">Número <span class="obr">*</span></label><input id="co_n" name="numero" inputmode="numeric" maxlength="12" value="${_cadAtr(o.numero || '')}" ${o.numero ? 'readonly' : ''}></div>
      <div class="cr-campo"><label for="co_m">Município</label><input id="co_m" name="municipio" maxlength="80" value="${_cadAtr(o.municipio || '')}"></div>
      <div class="cr-campo cheio"><label for="co_d">Descrição</label><input id="co_d" name="descricao" maxlength="200" value="${_cadAtr(o.descricao || '')}"></div>
      <label class="cad-check"><input type="checkbox" name="ativa" ${o.ativa ? 'checked' : ''}> Ativa (aparece ao abrir a OS)</label>
    </div><div class="cr-botoes"><button class="cr-btn principal" type="submit">Salvar</button></div></form>`;
  document.getElementById('cadVoltar').addEventListener('click', () => _cadObras());
  _cadForm(document.getElementById('cadForm'), '/cadastros/obras', _cadCampos, () => _cadObras('Obra salva.'));
}

// ---- Regra de cotações ----
async function _cadRegras(aviso) {
  const d = await _cadCarregar('/cadastros/regras');
  if (!d) return;
  _cadAlvo().innerHTML = `
    <div class="os-topo"><h3>Quantas cotações cada compra precisa</h3></div><div id="cadMsg"></div>
    <form class="cr-form" id="cadForm" novalidate>
      <p class="cr-intro">Vale antes de enviar para aprovação. Quem decide a faixa é a <b>maior</b> cotação da OS, e cada fornecedor conta uma vez só.</p>
      <div class="cad-regra cad-cab"><span>Valor até (R$)</span><span>Cotações</span><span></span></div>
      <div id="cadFaixas"></div>
      ${d.podeMudar ? `<button type="button" class="cr-btn peq" id="cadMaisFaixa">+ Faixa</button>
        <div class="cr-botoes"><button class="cr-btn principal" type="submit">Salvar regra</button></div>`
        : '<p class="cr-ajuda">Só quem aprova qualquer valor (Presidência) ou é super admin no Portal Rezende muda esta regra.</p>'}
      ${d.alteradoPor ? `<p class="cr-ajuda">Última mudança: ${esc(d.alteradoPor.split('@')[0])} em ${_crBr(d.alteradoEm)}</p>` : ''}
    </form>`;
  let faixas = d.faixas.map((f) => ({ ...f }));
  const caixa = document.getElementById('cadFaixas');
  const ler = () => [...caixa.children].map((l, i, t) => ({ ate: i === t.length - 1 ? null : l.querySelector('[data-k=ate]').value, minimo: Number(l.querySelector('[data-k=minimo]').value) }));
  const desenhar = () => {
    const trava = d.podeMudar ? '' : 'disabled';
    caixa.innerHTML = faixas.map((f, i) => `<div class="cad-regra">
      <div class="cr-campo">${i === faixas.length - 1 ? '<span>Acima disso</span>' : `<input data-k="ate" inputmode="decimal" aria-label="Valor até" value="${_cadAtr(_cadNum(f.ate))}" ${trava}>`}</div>
      <div class="cr-campo"><input data-k="minimo" type="number" min="1" max="10" aria-label="Cotações" value="${f.minimo}" ${trava}></div>
      ${d.podeMudar && i < faixas.length - 1 ? `<button type="button" class="cr-btn peq" data-tirar="${i}" aria-label="Tirar faixa">✕</button>` : '<span></span>'}</div>`).join('');
    caixa.querySelectorAll('[data-tirar]').forEach((b) => b.addEventListener('click', () => { faixas = ler(); faixas.splice(Number(b.dataset.tirar), 1); desenhar(); }));
  };
  desenhar();
  document.getElementById('cadMaisFaixa')?.addEventListener('click', () => {
    faixas = ler(); faixas.splice(faixas.length - 1, 0, { ate: '', minimo: faixas[faixas.length - 1].minimo }); desenhar();
  });
  _cadForm(document.getElementById('cadForm'), '/cadastros/regras', () => ({ faixas: ler() }), () => _cadRegras('Regra salva. Já vale para as próximas aprovações.'));
  if (aviso) _cadMsg(aviso);
}

// ---------------- Rateio por obra (sub-aba da Manutenção) ----------------

const _rat = { de: '', ate: '' };
async function renderRateio() {
  _cadEstilo();
  const alvo = document.getElementById('manutSub');
  if (!_rat.de) {
    const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santarem' }).format(new Date());
    _rat.de = `${hoje.slice(0, 7)}-01`; _rat.ate = hoje;
  }
  alvo.innerHTML = `
    <div class="os-topo"><h3>Rateio por obra</h3><span style="flex:1"></span><button class="cr-btn peq" id="ratCsv" hidden>Baixar planilha (CSV)</button></div>
    <p class="cr-intro">Valor aprovado das ordens de serviço, dividido pelas obras de cada uma. As compras da rua não entram, porque não têm obra.</p>
    <div class="cr-filtros">
      <div class="cr-campo"><label for="ratDe">Aprovadas de</label><input id="ratDe" type="date" value="${_rat.de}"></div>
      <div class="cr-campo"><label for="ratAte">até</label><input id="ratAte" type="date" value="${_rat.ate}"></div>
      <button class="cr-btn peq" id="ratFiltrar" style="min-height:34px">Filtrar</button></div>
    <div id="ratCorpo"><div class="estado-global"><span class="spinner"></span> Carregando…</div></div>`;
  document.getElementById('ratFiltrar').addEventListener('click', () => {
    _rat.de = document.getElementById('ratDe').value; _rat.ate = document.getElementById('ratAte').value; renderRateio();
  });
  let d;
  try { d = await api(`/rateio?de=${_rat.de}&ate=${_rat.ate}`); }
  catch (err) { const c = document.getElementById('ratCorpo'); if (c) c.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  const corpo = document.getElementById('ratCorpo');
  if (!corpo) return;
  if (!d.linhas.length) { corpo.innerHTML = '<div class="cr-vazio">Nenhuma OS aprovada nesse período.</div>'; return; }
  const nome = (l) => (l.tipo === 'obra' ? `Obra ${l.obra}` : l.tipo === 'sem_obra' ? `Sem obra · ${l.descricao}` : l.descricao);
  corpo.innerHTML = `
    <div class="cr-resumo"><span>Total <b>${moeda(d.total)}</b></span></div>
    ${d.linhas.map((l) => `<details class="os-bloco" style="margin-bottom:.6rem"><summary style="cursor:pointer">
        <b>${esc(nome(l))}</b> ${l.tipo === 'a_definir' ? '<span class="cr-chip cr-chip-aviso">Falta a obra</span>' : ''}
        <span class="cr-ajuda">${esc(l.tipo === 'obra' ? [l.municipio, l.descricao].filter(Boolean).join(' · ') : '')}</span>
        <b style="float:right">${moeda(l.valor)}</b></summary>
      ${l.ordens.map((o) => `<div class="cad-sug"><div class="f"><a href="/frota?aba=manutencao&sub=os&os=${o.id}">${esc(o.numero)}</a> · ${esc(veicTexto(o.placa))}<div class="cr-ajuda">pedido ${esc(o.pedido)} · ${esc(o.fornecedor || '')} · ${_crBr(o.aprovadoEm)}</div></div>
        <span class="cr-ajuda">${_cadNum(o.percentual)}%</span><b>${moeda(o.valor)}</b></div>`).join('')}</details>`).join('')}`;
  const bot = document.getElementById('ratCsv');
  bot.hidden = false;
  bot.addEventListener('click', () => {
    // Texto que começa com = + - @ viraria fórmula no Excel.
    const cel = (v) => { const t = String(v ?? ''); return `"${(/^[=+\-@]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
    const linhas = [['Obra', 'Descrição', 'Município', 'OS', 'Pedido', 'Veículo', 'Fornecedor', 'Aprovada em', '%', 'Valor']];
    for (const l of d.linhas) for (const o of l.ordens) linhas.push([l.obra || (l.tipo === 'sem_obra' ? 'Sem obra' : 'A definir'), l.descricao, l.municipio, o.numero, o.pedido, veicTexto(o.placa), o.fornecedor, _crBr(o.aprovadoEm), _cadNum(o.percentual), o.valor.toFixed(2).replace('.', ',')]);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`\uFEFF${linhas.map((l) => l.map(cel).join(';')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
    a.download = `rateio-por-obra-${_rat.de}-a-${_rat.ate}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
}
