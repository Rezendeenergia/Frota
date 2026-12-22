'use strict';

// ------------------------------------------------------------------ //
// ABA: Indicadores — área "Gestão da manutenção"
//   Plano de manutenção (vencidos / próximos), OS em cotação, OS para
//   aprovar, OS aprovadas esperando pagamento, compras da rua a conferir
//   e e-mails enviados. Dados: GET /api/frota/indicadores/gestao
//   (server/lib/indicadoresGestao.js). Usa esc(), moeda(), api() e
//   cardInd() de frota.js.
// ------------------------------------------------------------------ //

let _gestaoCache = null; // { ts, dados } — evita recarregar a cada troca de aba
const _GESTAO_TTL = 60 * 1000;

const _ROTULO_EMAIL = {
  compra_rua: 'Compras da rua', os_aprovacao: 'Pedidos de aprovação', os_pagamento: 'Pedidos de pagamento',
  plano_alerta: 'Alertas do plano', outro: 'Outros',
};

function _gDataBr(iso) {
  return iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '—';
}
function _gDias(n) {
  if (n == null) return '—';
  return n === 0 ? 'hoje' : n === 1 ? '1 dia' : `${n} dias`;
}
const _gLinkOs = (id) => `/frota?aba=manutencao&sub=os&os=${encodeURIComponent(id)}`;

function _gCard(label, valor, classe, detalhe, href) {
  const card = cardInd(label, valor, classe, detalhe);
  return href ? `<a class="ind-link" href="${esc(href)}">${card}</a>` : card;
}

function _gErro(bloco) {
  return bloco && bloco.erro ? `<div class="aviso-erro">⚠️ ${esc(bloco.erro)}</div>` : '';
}

function htmlGestao(d) {
  const plano = d.plano || {};
  const os = d.os || {};
  const compras = d.compras || {};
  const emails = d.emails || {};
  const usos = d.usos; // null = ainda não ativado no banco
  const erros = [plano, os, compras, emails, usos].map(_gErro).join('');

  const paraAprovar = os.paraAprovar || [];
  const emCotacao = os.emCotacao || [];
  const pagamento = os.aguardandoPagamento || [];

  const cards = `
    <div class="indicadores-grid">
      ${!plano.erro ? _gCard('Plano: vencidos', plano.vencidos ?? 0, plano.vencidos ? 'alerta' : '', `${plano.proximos ?? 0} chegando · ${plano.total ?? 0} itens`, '/frota?aba=manutencao&sub=plano') : ''}
      ${!os.erro ? _gCard('OS para aprovar', paraAprovar.length, paraAprovar.length ? 'laranja' : '', paraAprovar.length ? moeda(os.valorParaAprovar) + ' (menor cotação)' : 'nenhuma esperando', _filasTelas.aprovacoes ? '/frota?aba=aprovacoes' : '/frota?aba=manutencao&sub=os') : ''}
      ${!os.erro ? _gCard('OS em cotação', emCotacao.length, '', 'ainda sem pedido de aprovação', '/frota?aba=manutencao&sub=os') : ''}
      ${!os.erro ? _gCard('Aprovadas sem pagamento', pagamento.length, pagamento.length ? 'laranja' : '', 'esperando o financeiro', _filasTelas.pagamentos ? '/frota?aba=pagamentos' : '/frota?aba=manutencao&sub=os') : ''}
      ${!compras.erro ? _gCard('Compras a conferir', compras.aConferir ?? 0, compras.aConferir ? 'laranja' : '', compras.aConferir ? moeda(compras.valor) + (compras.maisAntiga ? ' · desde ' + _gDataBr(compras.maisAntiga) : '') : 'tudo conferido', '/frota?aba=compras') : ''}
      ${usos && !usos.erro ? _gCard('Veículos em uso', usos.emUso, usos.naoDevolvidos ? 'laranja' : '', usos.naoDevolvidos ? `${usos.naoDevolvidos} sem devolução para conferir` : 'nenhuma devolução esquecida', '/frota?aba=uso') : ''}
      ${!emails.erro ? _gCard('E-mails enviados', emails.total ?? 0, emails.falhas ? 'alerta' : '', `últimos ${emails.dias || 30} dias${emails.falhas ? ` · ${emails.falhas} com falha` : ''}`) : ''}
    </div>`;

  // OS que precisam de aprovação
  const tabAprovar = paraAprovar.length ? `
    <div class="secao">
      <h3 class="secao-titulo">OS que precisam de aprovação (${paraAprovar.length})</h3>
      <div class="tabela-wrap"><table>
        <thead><tr><th>OS</th><th>Veículo</th><th>Serviço</th><th>Cotações</th><th>Menor cotação</th><th>Esperando</th><th>Quem aprova</th><th></th></tr></thead>
        <tbody>${paraAprovar.map((o) => `<tr>
          <td><strong>${esc(o.numero)}</strong></td>
          <td>${veicHtml(o.placa)}</td>
          <td>${esc(o.descricao || '')}</td>
          <td>${o.qtdCotacoes}</td>
          <td style="font-weight:600">${o.menorValor != null ? moeda(o.menorValor) : '—'}${o.menorFornecedor ? ` <span class="g-sub">${esc(o.menorFornecedor)}</span>` : ''}</td>
          <td>${_gDias(o.diasEsperando)}</td>
          <td>${o.presidencia ? '<span class="chip chip-serv">Presidência</span>' : '<span class="chip">Gestor</span>'}</td>
          <td><a class="g-btn" href="${_gLinkOs(o.id)}">${o.euPossoAprovar ? 'Aprovar' : 'Abrir'}</a></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>` : '';

  // OS em cotação
  const tabCotacao = emCotacao.length ? `
    <div class="secao">
      <h3 class="secao-titulo">OS em cotação (${emCotacao.length})</h3>
      <div class="tabela-wrap"><table>
        <thead><tr><th>OS</th><th>Veículo</th><th>Serviço</th><th>Oficina</th><th>Aberta há</th><th>Cotações</th><th>Menor até agora</th><th></th></tr></thead>
        <tbody>${emCotacao.map((o) => `<tr>
          <td><strong>${esc(o.numero)}</strong></td>
          <td>${veicHtml(o.placa)}</td>
          <td>${esc(o.descricao || '')}</td>
          <td>${esc(o.oficina || '—')}</td>
          <td>${_gDias(o.diasAberta)}</td>
          <td>${o.qtdCotacoes ? o.qtdCotacoes : '<span class="chip chip-corretiva">nenhuma</span>'}</td>
          <td>${o.menorValor != null ? moeda(o.menorValor) : '—'}</td>
          <td><a class="g-btn" href="${_gLinkOs(o.id)}">Abrir</a></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>` : '';

  // Aprovadas aguardando o financeiro
  const tabPagamento = pagamento.length ? `
    <div class="secao">
      <h3 class="secao-titulo">Aprovadas, esperando o financeiro pagar (${pagamento.length})</h3>
      <div class="tabela-wrap"><table>
        <thead><tr><th>OS</th><th>Veículo</th><th>Fornecedor</th><th>Valor aprovado</th><th>Aprovada em</th><th></th></tr></thead>
        <tbody>${pagamento.map((o) => `<tr>
          <td><strong>${esc(o.numero)}</strong></td><td>${veicHtml(o.placa)}</td><td>${esc(o.fornecedor || '—')}</td>
          <td style="font-weight:600">${moeda(o.valor)}</td><td>${_gDataBr(o.aprovadoEm)}</td>
          <td><a class="g-btn" href="${_gLinkOs(o.id)}">Abrir</a></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </div>` : '';

  // Plano de manutenção: o que está vencido ou chegando
  const atencao = plano.atencao || [];
  const tabPlano = !plano.erro ? `
    <div class="secao">
      <h3 class="secao-titulo">Plano de manutenção</h3>
      <div class="g-plano-resumo">
        <span class="chip chip-corretiva">${plano.vencidos ?? 0} vencidos</span>
        <span class="chip chip-serv">${plano.proximos ?? 0} chegando</span>
        <span class="chip chip-preventiva">${plano.emDia ?? 0} em dia</span>
        ${plano.semBase ? `<span class="chip">${plano.semBase} sem base de cálculo</span>` : ''}
        <span class="g-sub">${plano.veiculos ?? 0} veículos no plano · ${plano.comOsAberta ?? 0} com OS aberta</span>
      </div>
      ${atencao.length ? `<div class="tabela-wrap"><table>
        <thead><tr><th>Veículo</th><th>Serviço</th><th>Situação</th><th>Previsto</th><th>OS</th></tr></thead>
        <tbody>${atencao.slice(0, 15).map((i) => `<tr>
          <td>${veicHtml(i.placa)}</td><td>${esc(i.servico)}</td>
          <td>${i.situacao === 'vencido' ? '<span class="chip chip-corretiva">Vencido</span>' : '<span class="chip chip-serv">Chegando</span>'}</td>
          <td>${_gDataBr(i.previsto)}</td>
          <td>${i.osAberta ? 'aberta' : '—'}</td>
        </tr>`).join('')}</tbody>
      </table></div>
      ${atencao.length > 15 ? `<p class="g-sub">Mais ${atencao.length - 15} itens no <a href="/frota?aba=manutencao&sub=plano">plano de manutenção</a>.</p>` : ''}`
      : `<p class="g-sub">${plano.total ? 'Nada vencido nem chegando.' : 'Nenhuma preventiva cadastrada ainda. Cadastre em <a href="/frota?aba=manutencao&sub=plano">Manutenção › Plano de manutenção</a>.'}</p>`}
    </div>` : '';

  // E-mails por tipo
  const tabEmails = !emails.erro && emails.total ? `
    <div class="secao">
      <h3 class="secao-titulo">E-mails enviados nos últimos ${emails.dias || 30} dias</h3>
      <div class="g-plano-resumo">
        ${(emails.porTipo || []).map((t) => `<span class="chip">${esc(_ROTULO_EMAIL[t.tipo] || t.tipo)}: ${t.qtd}</span>`).join('')}
        ${emails.ultimo ? `<span class="g-sub">último em ${_gDataBr(emails.ultimo)}</span>` : ''}
      </div>
    </div>` : '';

  return `
    <h3 class="secao-titulo g-titulo">Gestão da manutenção</h3>
    ${erros}
    ${cards}
    ${tabAprovar}
    ${tabCotacao}
    ${tabPagamento}
    ${tabPlano}
    ${tabEmails}`;
}

function _gEstilo() {
  if (document.getElementById('gestaoEstilo')) return;
  const st = document.createElement('style');
  st.id = 'gestaoEstilo';
  st.textContent = `
    .ind-link { text-decoration: none; color: inherit; display: block; }
    .ind-link .ind-card { height: 100%; transition: border-color .15s; }
    .ind-link:hover .ind-card { border-color: var(--laranja); }
    .g-titulo { margin-top: .5rem; }
    .g-sub { color: var(--texto-2); font-size: .8rem; }
    .g-plano-resumo { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; margin-bottom: .75rem; }
    .g-btn { display: inline-block; padding: .25rem .7rem; border-radius: 6px; border: 1px solid var(--laranja);
      color: var(--laranja-texto); font-weight: 600; font-size: .8rem; text-decoration: none; white-space: nowrap; }
    .g-btn:hover { background: var(--laranja-fundo); }
    .g-carregando { color: var(--texto-2); font-size: .9rem; padding: .5rem 0 1rem; }`;
  document.head.appendChild(st);
}

/** Preenche a área #indGestao da aba Indicadores. */
async function renderGestaoIndicadores() {
  const el = document.getElementById('indGestao');
  if (!el) return;
  _gEstilo();
  if (_gestaoCache && Date.now() - _gestaoCache.ts < _GESTAO_TTL) {
    el.innerHTML = htmlGestao(_gestaoCache.dados);
    return;
  }
  el.innerHTML = '<h3 class="secao-titulo g-titulo">Gestão da manutenção</h3><div class="g-carregando">Carregando plano, ordens de serviço e compras…</div>';
  try {
    const dados = await api('/indicadores/gestao');
    _gestaoCache = { ts: Date.now(), dados };
    const alvo = document.getElementById('indGestao'); // a pessoa pode ter trocado de aba
    if (alvo) alvo.innerHTML = htmlGestao(dados);
  } catch (err) {
    const alvo = document.getElementById('indGestao');
    if (alvo) alvo.innerHTML = `<h3 class="secao-titulo g-titulo">Gestão da manutenção</h3><div class="aviso-erro">⚠️ ${esc(err.message || 'Não foi possível carregar agora.')}</div>`;
  }
}
