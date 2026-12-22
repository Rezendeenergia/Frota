'use strict';

// ------------------------------------------------------------------ //
// Manutenção › Plano de manutenção (calendário da frota)
//
// Preventivas por veículo (KM, horas ou dias). Lista vencido / próximo /
// em dia, calendário do mês e "Gerar OS" (abre a OS preventiva ligada ao
// item; ao concluir a OS, o plano se renova sozinho).
//
// Usa moeda(), esc(), api() de frota.js, estilo cr-*/os-* e _osAbrir()
// de manutencao-os.js. Rotas em server/lib/planoManutencao.js.
// ------------------------------------------------------------------ //

const _pl = {
  dados: null,        // { hoje, itens, servicos, podeGerir }
  filtro: 'atencao',  // atencao (vencido+próximo) | vencido | proximo | em_dia | sem_base | ''
  busca: '',
  vista: 'calendario', // calendario | checagem | servicos | lista (status da frota) | veiculos | modelos (escolhidas no menu lateral)
  checagem: null,     // resumo da checagem diária por dia (calendário); null = indisponível
  status: '',         // filtro da lista da frota
  categoria: '',      // maquina | caminhao | leve | outro
  mes: null,          // 'AAAA-MM' do calendário
  diaAberto: null,    // 'AAAA-MM-DD|PLACA' detalhado abaixo do calendário
  uso: null,          // { hoje, veiculos, podeGerir } (vista veiculos)
  modelos: null,      // { modelos, podeGerir } (vista modelos)
  soPlano: true,      // vista veiculos: só os que têm plano
};

/** Vistas do plano, na ordem do menu lateral (abaixo de Manutenção). */
const _PL_VISTAS = [
  { id: 'calendario', rotulo: 'Calendário' },
  { id: 'checagem', rotulo: 'Checagem diária' },
  { id: 'servicos', rotulo: 'Serviços' },
  { id: 'lista', rotulo: 'Lista' },
  { id: 'veiculos', rotulo: 'Horímetro e KM' },
  { id: 'modelos', rotulo: 'Modelos por tipo' },
];

/** Abre uma vista do plano pelo menu lateral. */
function abrirVistaPlano(vista) {
  if (!_PL_VISTAS.some((v) => v.id === vista)) vista = 'calendario';
  _pl.vista = vista;
  _pl.diaAberto = null;
  if (typeof _chk !== 'undefined') _chk.placa = null;
  const naTela = abaAtiva === 'manutencao' && _manutSubAtiva === 'plano' && _pl.dados && document.getElementById('plCorpo');
  if (naTela) { _plDesenhar(); return; }
  _manutSubAtiva = 'plano';
  _os.aberta = null;
  trocarAba('manutencao');
}

/** Destaca no menu lateral a vista do plano aberta (ou nenhuma). */
function _plMarcarMenu() {
  const ativa = abaAtiva === 'manutencao' && _manutSubAtiva === 'plano' ? _pl.vista : null;
  document.querySelectorAll('.nav-subitem[data-plvista]').forEach((b) => b.classList.toggle('active', b.dataset.plvista === ativa));
}

const _PL_SIT = {
  vencido:  { rotulo: 'Vencida',            classe: 'cr-chip-erro' },
  proximo:  { rotulo: 'Próxima',            classe: 'cr-chip-aviso' },
  em_dia:   { rotulo: 'Em dia',             classe: 'cr-chip-ok' },
  sem_base: { rotulo: 'Falta última execução', classe: 'os-chip-info' },
};
const _PL_ORDEM = { vencido: 0, proximo: 1, sem_base: 2, em_dia: 3 };

function _plEstilo() {
  if (document.getElementById('pl-estilo')) return;
  const st = document.createElement('style');
  st.id = 'pl-estilo';
  st.textContent = `
    .pl-busca { flex: 0 1 280px; min-width: 180px; height: 38px; padding: 0 .75rem 0 2rem; font: inherit; font-size: .88rem; color: var(--texto);
      border: 1px solid var(--linha-forte); border-radius: var(--raio-p); background: var(--sup) no-repeat .6rem center / 14px
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23889' stroke-width='2'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='m20 20-3.5-3.5'/%3E%3C/svg%3E"); }
    .pl-busca:focus { outline: none; border-color: var(--laranja); box-shadow: 0 0 0 3px var(--laranja-fundo); }
    .pl-cal { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
    .pl-cal .cab { font: 600 .72rem var(--f-texto); color: var(--texto-3); text-transform: uppercase; text-align: center; padding: .3rem 0; }
    .pl-dia { min-height: 92px; background: var(--sup); border: 1px solid var(--linha); border-radius: var(--raio-p); padding: .3rem .35rem; font-size: .74rem; overflow: hidden; }
    .pl-dia.fora { opacity: .4; }
    .pl-dia.hoje { border-color: var(--laranja); box-shadow: 0 0 0 1px var(--laranja) inset; }
    .pl-dia .d { font-weight: 700; color: var(--texto-3); margin-bottom: .2rem; }
    .pl-ev { display: block; width: 100%; text-align: left; border: 0; font: inherit; cursor: pointer; border-radius: 4px; padding: .1rem .3rem; margin-bottom: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      background: var(--ok-fundo); color: var(--ok); }
    .pl-ev.proximo { background: var(--aviso-fundo); color: var(--aviso); }
    .pl-ev.vencido { background: var(--alerta-fundo); color: var(--alerta); }
    .pl-ev.cotar { background: var(--info-fundo); color: var(--info); }
    .pl-ev.retorno { background: var(--laranja-fundo); color: var(--laranja-texto); font-weight: 600; }
    .pl-legenda { display: inline-flex; gap: .35rem; align-items: center; flex-wrap: wrap; font-size: .74rem; color: var(--texto-3); }
    .pl-legenda i.pl-ev { display: inline-block; width: 12px; height: 12px; padding: 0; margin: 0 0 0 .4rem; }
    .pl-calnav { display: flex; gap: .5rem; align-items: center; margin-bottom: .6rem; }
    .pl-calnav b { font-family: var(--f-titulo); font-size: 1rem; min-width: 150px; text-align: center; text-transform: capitalize; }
    .pl-atras { background: var(--alerta-fundo); color: var(--alerta); border-radius: var(--raio-p); padding: .6rem .8rem; font-size: .84rem; margin-bottom: .8rem; }
    .pl-gat { white-space: nowrap; }
    .pl-chk { margin: 0; padding: .3rem .4rem .3rem 1.8rem; border: 1px solid var(--linha-forte); border-radius: var(--raio-p); background: var(--fundo); max-height: 320px; overflow: auto; }
    .pl-chk li { padding: .2rem 0; font-size: .86rem; }
    .pl-chk li span { margin-right: .4rem; }
    .pl-chk li .cr-btn { padding: 0 .45rem; min-height: 24px; }
    .pl-chk li.vazio { list-style: none; margin-left: -1.4rem; color: var(--texto-3); }
    .pl-dica { background: var(--sup-2, var(--fundo)); border: 1px solid var(--laranja); border-radius: var(--raio-p); padding: .6rem .8rem; font-size: .86rem; margin-bottom: .8rem; line-height: 1.5; }
    .pl-dica .cr-btn { margin-left: .4rem; }
    .pl-placas { max-height: 220px; overflow: auto; border: 1px solid var(--linha-forte); border-radius: var(--raio-p); padding: .4rem .6rem; background: var(--fundo);
      display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: .15rem .6rem; }
    .pl-placas label { display: flex; gap: .35rem; align-items: center; font-size: .84rem; font-weight: 500; color: var(--texto); }
    .pl-placas input { min-height: 0 !important; width: auto !important; }
    #plModItens .mi-serv { min-width: 320px; }
    #plModItens tr.pl-importado td { background: var(--laranja-fundo); }
    #plModItens td { padding-top: .3rem; padding-bottom: .3rem; }
    @media (max-width: 640px) { .pl-dia { min-height: 56px; font-size: .66rem; } }
  `;
  document.head.appendChild(st);
}

async function renderPlano() {
  _plEstilo(); _chkEstilo();
  _plMarcarMenu();
  const alvo = document.getElementById('manutSub');
  alvo.innerHTML = '<div class="estado-global"><span class="spinner"></span> Calculando o plano…</div>';
  try {
    // lista de veículos (para o formulário) vem das opções das OS
    if (!_os.opcoes) _os.opcoes = await api('/os/opcoes');
    [_pl.dados, _pl.checagem] = await Promise.all([api('/plano'), _chkResumo()]);
  } catch (err) {
    alvo.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`;
    return;
  }
  if (!_pl.mes) _pl.mes = _pl.dados.hoje.slice(0, 7);
  _plDesenhar();
}

function _plDesenhar() {
  const { itens, podeGerir } = _pl.dados;
  const conta = (s) => itens.filter((i) => i.situacao === s).length;
  const cards = [
    { id: 'atencao', n: conta('vencido') + conta('proximo'), r: 'Precisam de atenção' },
    { id: 'vencido', n: conta('vencido'), r: 'Vencidas' },
    { id: 'proximo', n: conta('proximo'), r: 'Próximas' },
    { id: 'em_dia', n: conta('em_dia'), r: 'Em dia' },
    { id: 'sem_base', n: conta('sem_base'), r: 'Sem última execução' },
    { id: '', n: itens.length, r: 'Todos os itens' },
  ];
  const rotuloVista = (_PL_VISTAS.find((v) => v.id === _pl.vista) || {}).rotulo || '';
  const busca = _pl.vista !== 'modelos';
  document.getElementById('manutSub').innerHTML = `
    <div class="os-topo">
      <h3>Plano de manutenção${rotuloVista ? ` <span class="sub" style="font-weight:600">· ${esc(rotuloVista)}</span>` : ''}</h3>
      <span style="flex:1"></span>
      ${busca ? `<input id="plBusca" class="pl-busca" type="search" value="${esc(_pl.busca)}"
        placeholder="${['veiculos', 'lista', 'checagem'].includes(_pl.vista) ? 'Buscar TAG, placa, modelo ou cor' : 'Buscar TAG, placa ou serviço'}"
        aria-label="Buscar">` : ''}
      ${podeGerir ? `<button class="cr-btn peq" id="plAlerta" title="Envia agora o e-mail de vencidas e próximas">Enviar alerta</button>
        <button class="cr-btn principal" id="plNovo" style="flex:0 0 auto">+ Novo item</button>` : ''}
    </div>
    <div class="os-cards" ${_pl.vista !== 'servicos' ? 'style="display:none"' : ''}>${cards.map((c) =>
      `<button class="os-card ${_pl.filtro === c.id ? 'ativo' : ''}" data-f="${c.id}"><div class="n">${c.n}</div><div class="r">${esc(c.r)}</div></button>`).join('')}</div>
    <div id="plCorpo"></div>`;
  document.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => { _pl.filtro = b.dataset.f; _plDesenhar(); }));
  document.getElementById('plBusca')?.addEventListener('input', (e) => { _pl.busca = e.target.value; _plCorpo(); });
  _plMarcarMenu();
  _osUrl();
  document.getElementById('plNovo')?.addEventListener('click', () => _plForm());
  document.getElementById('plAlerta')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const r = await api('/plano/alerta', { method: 'POST' });
      alert(r.enviado ? `Alerta enviado: ${r.vencidos} vencida(s), ${r.proximos} próxima(s).`
        : (r.vencidos + r.proximos ? 'Nada enviado: o e-mail do plano não está configurado.' : 'Nada a avisar: nenhuma vencida ou próxima.'));
    } catch (err) { alert(err.message); }
    e.target.disabled = false;
  });
  _plCorpo();
}

function _plFiltrados(todasSituacoes = false) {
  const b = _pl.busca.trim().toLowerCase();
  return _pl.dados.itens
    .filter((i) => todasSituacoes || !_pl.filtro ? true : _pl.filtro === 'atencao' ? ['vencido', 'proximo'].includes(i.situacao) : i.situacao === _pl.filtro)
    .filter((i) => !b || veicBusca(i.placa).includes(b) || i.servico.toLowerCase().includes(b) || (i.veiculo?.modelo || '').toLowerCase().includes(b))
    .sort((a, b2) => (_PL_ORDEM[a.situacao] - _PL_ORDEM[b2.situacao]) || String(a.previsto || '9').localeCompare(String(b2.previsto || '9')) || a.placa.localeCompare(b2.placa));
}

function _plCorpo() {
  if (_pl.vista === 'lista') return _plFrota();
  if (_pl.vista === 'calendario') return _plCalendario();
  if (_pl.vista === 'checagem') return _plChecagem();
  if (_pl.vista === 'veiculos') return _plVeiculos();
  if (_pl.vista === 'modelos') return _plModelos();
  const el = document.getElementById('plCorpo');
  const lista = _plFiltrados();
  const g = _pl.dados.podeGerir;
  if (!lista.length) {
    el.innerHTML = `<div class="cr-vazio">${_pl.dados.itens.length ? 'Nenhum item com esse filtro.' : 'O plano ainda está vazio.'}${g && !_pl.dados.itens.length ? ' Use “+ Novo item” para cadastrar as preventivas (dá para escolher várias placas de uma vez).' : ''}</div>`;
    return;
  }
  const intervalo = (i) => [i.intervalo_km ? `${Number(i.intervalo_km).toLocaleString('pt-BR')} km` : '', i.intervalo_horas ? `${i.intervalo_horas} h` : '', i.intervalo_dias ? `${i.intervalo_dias} dias` : ''].filter(Boolean).join(' ou ');
  const ultima = (i) => [i.ultima_data ? _crBr(i.ultima_data) : '', i.ultimo_km != null ? `${Number(i.ultimo_km).toLocaleString('pt-BR')} km` : '', i.ultimo_horimetro != null ? `${i.ultimo_horimetro} h` : ''].filter(Boolean).join(' · ') || '—';
  const proximo = (i) => i.gatilhos.map((t) => {
    if (t.semBase) {
      const nome = t.tipo === 'dias' ? 'data' : t.tipo === 'km' ? 'KM' : 'horímetro';
      return `<div class="pl-gat sub">${nome}: ${t.falta === 'atual' ? `sem ${nome} atual no abastecimento` : 'falta a última execução'}</div>`;
    }
    const f = t.tipo === 'dias' ? (t.falta <= 0 ? `venceu há ${-t.falta} dia(s)` : `em ${t.falta} dia(s)`)
      : t.tipo === 'km' ? (t.falta <= 0 ? `passou ${Math.abs(t.falta).toLocaleString('pt-BR')} km` : `faltam ${t.falta.toLocaleString('pt-BR')} km`)
        : (t.falta <= 0 ? `passou ${Math.abs(t.falta)} h` : `faltam ${t.falta} h`);
    return `<div class="pl-gat">${esc(t.texto)} <span class="sub">(${esc(f)}${t.estimado ? ', estimado pela média' : ''})</span></div>`;
  }).join('');
  el.innerHTML = `
    <div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>Veículo</th><th>Serviço</th><th>A cada</th><th>Última</th><th>Próxima</th><th>Previsto</th><th>Situação</th><th></th></tr></thead>
      <tbody>${lista.map((i) => {
        const s = _PL_SIT[i.situacao] || { rotulo: i.situacao, classe: '' };
        const acoes = [];
        if (i.os_aberta_id) acoes.push(`<button class="cr-btn peq" data-veros="${i.os_aberta_id}">Ver OS</button>`);
        else if (g) acoes.push(`<button class="cr-btn peq" data-gerar="${i.id}">Gerar OS</button>`);
        if (g) acoes.push(`<button class="cr-btn peq" data-exec="${i.id}" title="Registrar uma execução feita sem OS">Feito</button>`,
          `<button class="cr-btn peq" data-editar="${i.id}">Editar</button>`);
        return `<tr>
          <td>${veicHtml(i.placa)}<div class="sub">${i.intervalo_horas && i.uso?.horimetro != null ? `${Number(i.uso.horimetro).toLocaleString('pt-BR')} h` : i.uso?.km != null ? `KM ${Number(i.uso.km).toLocaleString('pt-BR')}` : ''}</div></td>
          <td>${esc(i.servico)}${i.unico ? ' <span class="cr-chip os-chip-info">só uma vez</span>' : ''}${i.obs ? `<div class="sub">${esc(i.obs)}</div>` : ''}
            ${i.checklist?.length ? `<div class="sub" title="${esc(i.checklist.join('\n'))}">✓ lista com ${i.checklist.length} item(ns)</div>` : ''}</td>
          <td>${esc(intervalo(i))}</td>
          <td>${esc(ultima(i))}</td>
          <td>${proximo(i)}</td>
          <td>${i.previsto ? _crBr(i.previsto) : '—'}</td>
          <td><span class="cr-chip ${s.classe}">${esc(s.rotulo)}</span>${i.os_aberta_id ? '<div class="sub">OS aberta</div>' : ''}</td>
          <td><div class="cr-acoes">${acoes.join('')}</div></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>`;
  const porId = (id) => _pl.dados.itens.find((x) => String(x.id) === String(id));
  el.querySelectorAll('[data-veros]').forEach((b) => b.addEventListener('click', () => _plIrParaOs(Number(b.dataset.veros))));
  el.querySelectorAll('[data-editar]').forEach((b) => b.addEventListener('click', () => _plForm(porId(b.dataset.editar))));
  el.querySelectorAll('[data-exec]').forEach((b) => b.addEventListener('click', () => _plExecutado(porId(b.dataset.exec))));
  el.querySelectorAll('[data-gerar]').forEach((b) => b.addEventListener('click', async () => {
    const it = porId(b.dataset.gerar);
    if (!confirm(`Abrir OS preventiva para ${veicCurto(it.placa)}: ${it.servico}?`)) return;
    b.disabled = true;
    try {
      const r = await api(`/plano/${it.id}/gerar-os`, { method: 'POST' });
      _plIrParaOs(r.os.id);
    } catch (err) { alert(err.message); b.disabled = false; }
  }));
}

function _plIrParaOs(id) {
  _manutSubAtiva = 'os';
  _os.aberta = id;
  renderManutencaoAbas('os');
}

// ---------------- Calendário ----------------

const _PL_CAT = { maquina: 'Máquina (horas)', caminhao: 'Caminhão (KM)', leve: 'Leve (KM)', embarcacao: 'Embarcação', outro: 'Outro' };

/** Agendamentos de retorno ativos (null quando falta o SQL 010). */
function _plAgendamentos() {
  return (_pl.dados.agendamentos || []).filter((a) => a.status === 'agendado');
}

function _plCalendario() {
  const el = document.getElementById('plCorpo');
  const hoje = _pl.dados.hoje;
  const [ano, mes] = _pl.mes.split('-').map(Number);
  const primeiro = new Date(Date.UTC(ano, mes - 1, 1));
  const inicio = new Date(primeiro.getTime() - primeiro.getUTCDay() * 86400000);
  const lista = _plFiltrados(true); // o calendário mostra tudo (os cartões filtram só a lista de serviços)
  const b = _pl.busca.trim().toLowerCase();
  const atrasados = lista.filter((i) => i.situacao === 'vencido');
  const semData = lista.filter((i) => !i.previsto && i.situacao !== 'sem_base' && (i.intervalo_horas || i.intervalo_km));
  // Eventos por dia: parada (vencimento), cotar peças (aviso antes) e retorno da operação (agendado).
  const porDia = {};
  const grupo = (dia, placa, tipo) => ((porDia[dia] ||= {})[`${tipo}|${placa}`] ||= { placa, dia, tipo, itens: [], situacao: 'em_dia' });
  for (const i of lista) {
    if (i.previsto) {
      const g = grupo(i.previsto < hoje ? hoje : i.previsto, i.placa, 'parada');
      g.itens.push(i);
      if (_PL_ORDEM[i.situacao] < _PL_ORDEM[g.situacao]) g.situacao = i.situacao;
    }
    if (i.cotar && i.cotar >= hoje && i.situacao === 'em_dia') grupo(i.cotar, i.placa, 'cotar').itens.push(i);
  }
  for (const a of _plAgendamentos()) {
    if (b && !veicBusca(a.placa).includes(b)) continue;
    const g = grupo(a.data, a.placa, 'retorno');
    g.agendamento = a;
    g.itens = _plItensDoRetorno(a);
  }
  // Checagem diária: um resumo por dia (até hoje), não uma linha por máquina.
  for (const d of _pl.checagem?.dias || []) {
    if (b) continue;
    (porDia[d.data] ||= {})['checagem|'] = { placa: '', dia: d.data, tipo: 'checagem', itens: [], situacao: 'em_dia', resumo: d };
  }
  const nomeMes = primeiro.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const diasNoMes = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const celulas = Math.ceil((primeiro.getUTCDay() + diasNoMes) / 7) * 7;
  const ordemTipo = { checagem: -1, retorno: 0, parada: 1, cotar: 2 };
  const totalMaq = _pl.checagem?.maquinas || 0;
  const rotulo = (g) => g.tipo === 'checagem' ? `✓ Checagem ${g.resumo.feitas}${totalMaq ? `/${totalMaq}` : ''}${g.resumo.problemas ? ` · ⚠ ${g.resumo.problemas}` : ''}`
    : g.tipo === 'retorno' ? `↩ ${veicCodigo(g.placa)} · retorno${g.agendamento.os_id ? ' (OS)' : ''}`
    : g.tipo === 'cotar' ? `🛒 ${veicCodigo(g.placa)} · cotar ${g.itens.length}`
      : `${veicCodigo(g.placa)} · ${g.itens.length === 1 ? g.itens[0].servico : `${g.itens.length} serviços`}`;
  let html = '';
  for (let k = 0; k < celulas; k++) {
    const d = new Date(inicio.getTime() + k * 86400000);
    const iso = d.toISOString().slice(0, 10);
    const evs = Object.entries(porDia[iso] || {}).sort(([, x], [, y]) => ordemTipo[x.tipo] - ordemTipo[y.tipo] || _PL_ORDEM[x.situacao] - _PL_ORDEM[y.situacao] || x.placa.localeCompare(y.placa));
    html += `<div class="pl-dia ${d.getUTCMonth() !== mes - 1 ? 'fora' : ''} ${iso === hoje ? 'hoje' : ''}">
      <div class="d">${d.getUTCDate()}${evs.length > 1 ? ` <span class="sub">· ${evs.length}</span>` : ''}</div>
      ${evs.slice(0, 5).map(([chave, g]) => `<button type="button" class="pl-ev ${g.tipo === 'parada' ? g.situacao : g.tipo === 'checagem' ? `chk${g.resumo.problemas ? ' prob' : ''}` : g.tipo}" data-dia="${esc(`${iso}|${chave}`)}"
        title="${esc((g.placa ? `${veicTexto(g.placa)}\n` : '') + g.itens.map((i) => i.servico).join('\n') || g.agendamento?.obs || '')}">${esc(rotulo(g))}</button>`).join('')}
      ${evs.length > 5 ? `<span class="sub">+${evs.length - 5}</span>` : ''}
    </div>`;
  }
  const pode = _pl.dados.podeGerir;
  el.innerHTML = `
    ${atrasados.length ? `<div class="pl-atras"><b>${atrasados.length} vencida(s)</b> aparecem no dia de hoje.</div>` : ''}
    ${semData.length ? `<div class="cr-ajuda" style="margin-bottom:.6rem">${semData.length} serviço(s) por horas/KM sem data prevista: falta o horímetro/KM atual ou a média por dia (aba “Horímetro e KM”).</div>` : ''}
    ${_pl.dados.agendamentos === null ? '<div class="cr-ajuda" style="margin-bottom:.6rem">Agendamento de retorno indisponível: falta aplicar o SQL 010 no banco.</div>' : ''}
    <div class="pl-calnav">
      <button class="cr-btn peq" id="plAnt">‹</button><b>${esc(nomeMes)}</b><button class="cr-btn peq" id="plProx">›</button>
      <button class="cr-btn peq" id="plHoje">Hoje</button>
      ${pode && _pl.dados.agendamentos !== null ? '<button class="cr-btn peq" id="plAgendarCal">+ Agendar retorno da operação</button>' : ''}
      <span class="pl-legenda"><i class="pl-ev retorno"></i>retorno agendado <i class="pl-ev em_dia"></i>parada prevista <i class="pl-ev proximo"></i>próxima <i class="pl-ev vencido"></i>vencida <i class="pl-ev cotar"></i>cotar e comprar (50 h antes)${_pl.checagem ? ' <i class="pl-ev chk"></i>checagem diária feitas/máquinas' : ''}</span>
    </div>
    <div id="plAgCal"></div>
    <div class="pl-cal">${['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'].map((d) => `<div class="cab">${d}</div>`).join('')}${html}</div>
    <p class="cr-ajuda">Máquinas: a data vem do horímetro atual + horas por dia (padrão 8 h). Caminhões e leves: do KM atual + KM por dia, ou do retorno agendado. Clique num evento para ver a revisão.</p>
    <div id="plDiaDet"></div>`;
  const mover = (n) => {
    const d = new Date(Date.UTC(ano, mes - 1 + n, 1));
    _pl.mes = d.toISOString().slice(0, 7);
    _plCalendario();
  };
  document.getElementById('plAnt').addEventListener('click', () => mover(-1));
  document.getElementById('plProx').addEventListener('click', () => mover(1));
  document.getElementById('plHoje').addEventListener('click', () => { _pl.mes = hoje.slice(0, 7); _plCalendario(); });
  document.getElementById('plAgendarCal')?.addEventListener('click', () => _plAgendarForm(null, document.getElementById('plAgCal')));
  const abrir = (chave) => {
    const [dia, ...resto] = chave.split('|');
    const g = porDia[dia]?.[resto.join('|')];
    if (g?.tipo === 'checagem') { _pl.diaAberto = null; _chk.data = dia; _chk.placa = null; _pl.vista = 'checagem'; _plDesenhar(); return; }
    if (g) _plRevisao(g);
  };
  el.querySelectorAll('[data-dia]').forEach((bt) => bt.addEventListener('click', () => { _pl.diaAberto = bt.dataset.dia; abrir(bt.dataset.dia); }));
  if (_pl.diaAberto) abrir(_pl.diaAberto);
}

/**
 * Serviços a fazer num retorno: os que já vencem até a data do retorno; se
 * nenhum vence, só os do próximo marco (ex.: 500 h), não o plano inteiro.
 */
function _plItensDoRetorno(a) {
  const itens = _pl.dados.itens.filter((i) => i.placa === a.placa && i.ativo !== false && (i.previsto || i.situacao === 'vencido'));
  const devidos = itens.filter((i) => i.situacao === 'vencido' || i.previsto <= a.data);
  if (devidos.length) return devidos;
  const prox = itens.map((i) => i.previsto).sort()[0];
  return prox ? itens.filter((i) => i.previsto === prox) : [];
}

/** Detalhe de uma revisão (um veículo num dia): serviços, OS única e "feito". */
function _plRevisao(g) {
  const el = document.getElementById('plDiaDet');
  if (!el || !g) return;
  const pode = _pl.dados.podeGerir;
  const ag = g.agendamento || null;
  const livres = g.itens.filter((i) => !i.os_aberta_id);
  const osAbertas = [...new Set([...g.itens.map((i) => i.os_aberta_id), ag?.os_id].filter(Boolean))];
  const u = _pl.dados.frota?.find((v) => v.placa === g.placa)?.uso || g.itens[0]?.uso || {};
  const titulo = ag ? `retorno da operação em ${_crBr(g.dia)}` : g.tipo === 'cotar' ? `cotar e comprar a partir de ${_crBr(g.dia)}` : `parada prevista ${_crBr(g.dia)}`;
  el.innerHTML = `
    <div class="cr-form" style="margin-top:1rem;max-width:none">
      <div class="os-topo" style="margin:0 0 .5rem"><h3 style="margin:0">${esc(veicCurto(g.placa))} · ${esc(titulo)}</h3>
        <span class="sub">${esc(veicTexto(g.placa).replace(`${veicCurto(g.placa)} · `, ''))}${u.horimetro != null ? ` · horímetro ${Number(u.horimetro).toLocaleString('pt-BR')} h` : ''}${u.km != null && u.kmFonte !== 'cadastro' ? ` · KM ${Number(u.km).toLocaleString('pt-BR')}` : ''}</span>
        <span style="flex:1"></span><button class="cr-btn peq" id="plDetFechar">Fechar</button></div>
      ${ag?.obs ? `<p class="cr-ajuda" style="margin-top:0">${esc(ag.obs)}</p>` : ''}
      ${g.tipo === 'cotar' ? '<p class="cr-ajuda" style="margin-top:0">Faltam cerca de 50 h (ou o aviso de KM) para estes serviços vencerem: hora de cotar e comprar os itens.</p>' : ''}
      ${g.itens.length ? `<table class="cr-tabela"><thead><tr>${pode ? '<th><input type="checkbox" id="plDetTodos" checked></th>' : ''}<th>Serviço</th><th>Vence</th><th>Situação</th></tr></thead><tbody>
        ${g.itens.map((i) => `<tr>${pode ? `<td><input type="checkbox" class="plDetIt" value="${i.id}" checked></td>` : ''}
          <td>${esc(i.servico)}${i.unico ? ' <span class="cr-chip os-chip-info">só uma vez</span>' : ''}${i.obs ? `<div class="sub">${esc(i.obs)}</div>` : ''}
            ${i.checklist?.length ? `<div class="sub">${i.checklist.map(esc).join(' · ')}</div>` : ''}</td>
          <td>${i.previsto ? _crBr(i.previsto) : '—'}<div class="sub">${esc((i.gatilhos || []).filter((x) => !x.semBase).map((x) => x.texto).join(' ou '))}</div></td>
          <td><span class="cr-chip ${(_PL_SIT[i.situacao] || {}).classe || ''}">${esc((_PL_SIT[i.situacao] || {}).rotulo || i.situacao)}</span>${i.os_aberta_id ? '<div class="sub">OS aberta</div>' : ''}</td></tr>`).join('')}
      </tbody></table>` : `<div class="cr-ajuda">Nenhum serviço do plano vence perto desta data${ag ? '. Dá para abrir a OS pela aba Ordens de serviço, ou cadastrar a manutenção no plano.' : '.'}</div>`}
      ${pode ? `
      <div class="cr-botoes" style="flex-wrap:wrap">
        ${livres.length ? '<button class="cr-btn principal" id="plDetOs" style="flex:0 0 auto">Gerar uma OS com os marcados</button>' : ''}
        ${osAbertas.map((id) => `<button class="cr-btn" data-veros="${id}">Ver OS</button>`).join('')}
        ${ag ? `<button class="cr-btn" id="plAgMudar">Mudar a data</button><button class="cr-btn" id="plAgFeito">Retorno feito</button><button class="cr-btn" id="plAgCancelar">Cancelar agendamento</button>` : ''}
      </div>
      ${g.itens.length ? `<div class="cr-grade" style="margin-top:.6rem">
        <div class="cr-campo"><label>Feito em</label><input id="plDetData" type="date" max="${esc(_pl.dados.hoje)}" value="${esc(_pl.dados.hoje)}"></div>
        <div class="cr-campo"><label>Horímetro</label><input id="plDetH" inputmode="decimal" value="${esc(u.horimetro ?? '')}"></div>
        <div class="cr-campo"><label>KM</label><input id="plDetKm" type="number" min="0" inputmode="numeric" value="${esc(u.kmFonte !== 'cadastro' ? (u.km ?? '') : '')}"></div>
        <div class="cr-campo" style="align-self:end"><button class="cr-btn" id="plDetFeito" title="Para revisão feita sem OS no sistema">Registrar marcados como feitos</button></div>
      </div>` : ''}
      <div id="plDetMsg"></div>` : ''}
    </div>`;
  const marcados = () => [...el.querySelectorAll('.plDetIt')].filter((c) => c.checked).map((c) => Number(c.value));
  const post = (rota, corpo) => api(rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  document.getElementById('plDetFechar').addEventListener('click', () => { _pl.diaAberto = null; el.innerHTML = ''; });
  document.getElementById('plDetTodos')?.addEventListener('change', (e) => el.querySelectorAll('.plDetIt').forEach((c) => { c.checked = e.target.checked; }));
  el.querySelectorAll('[data-veros]').forEach((b) => b.addEventListener('click', () => _plIrParaOs(Number(b.dataset.veros))));
  document.getElementById('plDetOs')?.addEventListener('click', async (e) => {
    const ids = marcados().filter((id) => livres.some((i) => i.id === id));
    if (!ids.length) return alert('Marque os serviços que ainda não têm OS.');
    if (!confirm(`Abrir uma OS preventiva para ${veicCurto(g.placa)} com ${ids.length} serviço(s)?`)) return;
    e.target.disabled = true;
    try {
      const r = await post('/plano/gerar-os-lote', { ids, agendamento_id: ag?.id || null });
      _plIrParaOs(r.os.id);
    } catch (err) { alert(err.message); e.target.disabled = false; }
  });
  document.getElementById('plDetFeito')?.addEventListener('click', async (e) => {
    const ids = marcados();
    if (!ids.length) return alert('Marque os serviços feitos.');
    if (!confirm(`Registrar ${ids.length} serviço(s) de ${veicCurto(g.placa)} como feitos?`)) return;
    _pl.diaAberto = null;
    await _plPost('/plano/executado-lote', {
      ids, data: document.getElementById('plDetData').value,
      horimetro: document.getElementById('plDetH').value, km: document.getElementById('plDetKm').value,
    }, e.target, document.getElementById('plDetMsg'));
  });
  const mudarAg = async (corpo, botao) => {
    botao.disabled = true;
    try { await post(`/plano/agendamentos/${ag.id}`, corpo); _pl.diaAberto = null; await renderPlano(); } catch (err) { alert(err.message); botao.disabled = false; }
  };
  document.getElementById('plAgMudar')?.addEventListener('click', (e) => {
    const nova = prompt('Nova data do retorno (dd/mm/aaaa):', _crBr(ag.data));
    if (!nova) return;
    const m = nova.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) return alert('Use o formato dd/mm/aaaa.');
    mudarAg({ data: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` }, e.target);
  });
  document.getElementById('plAgFeito')?.addEventListener('click', (e) => { if (confirm('Dar este retorno como feito?')) mudarAg({ status: 'feito' }, e.target); });
  document.getElementById('plAgCancelar')?.addEventListener('click', (e) => { if (confirm('Cancelar este agendamento?')) mudarAg({ status: 'cancelado' }, e.target); });
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/** Formulário de agendamento do retorno da operação (placa fixa ou escolhida). */
function _plAgendarForm(placa, alvo) {
  if (!alvo) return;
  if (alvo.dataset.aberto === '1') { alvo.innerHTML = ''; alvo.dataset.aberto = ''; return; }
  alvo.dataset.aberto = '1';
  const veics = (_pl.dados.frota || []).filter((v) => v.categoria !== 'outro' || v.placa === placa);
  alvo.innerHTML = `
    <form class="cr-grade plAgF" novalidate style="margin:.4rem 0 .8rem">
      ${placa ? `<input type="hidden" name="placa" value="${esc(placa)}">` : `
      <div class="cr-campo"><label>Veículo</label><input name="placa" list="plAgPlacas" placeholder="TAG ou placa" maxlength="20">
        <datalist id="plAgPlacas">${veicOpcoes(veics.map((v) => v.placa))}</datalist></div>`}
      <div class="cr-campo"><label>Dia que volta da operação${placa ? ` (${esc(veicCurto(placa))})` : ''}</label><input name="data" type="date" min="${esc(_pl.dados.hoje)}"></div>
      <div class="cr-campo"><label>Observação</label><input name="obs" maxlength="300" placeholder="Ex.: volta de Juruti para a base"></div>
      <div class="cr-campo" style="align-self:end"><button class="cr-btn principal" type="submit" style="flex:0 0 auto">Agendar</button></div>
      <div class="cr-campo cheio plAgMsg"></div>
    </form>`;
  const f = alvo.querySelector('form');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f).entries());
    const msg = f.querySelector('.plAgMsg');
    if (!d.placa || !d.data) { msg.innerHTML = '<div class="cr-msg erro">Informe o veículo e a data.</div>'; return; }
    const { placa: escolhida, veiculo, erro } = veicResolver(d.placa);
    if (erro || (!veiculo && _vid.porPlaca.size)) { msg.innerHTML = `<div class="cr-msg erro">${esc(erro || `${d.placa} não está na lista de veículos.`)}</div>`; return; }
    d.placa = escolhida;
    const bt = f.querySelector('button'); bt.disabled = true;
    try {
      await api('/plano/agendar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
      _pl.mes = d.data.slice(0, 7);
      await renderPlano();
    } catch (err) { msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`; bt.disabled = false; }
  });
}

// ---------------- Lista: status de cada veículo da frota ----------------

const _PL_STATUS_V = {
  vencida:   { rotulo: 'Vencida',               classe: 'cr-chip-erro' },
  proxima:   { rotulo: 'Próxima (cotar)',       classe: 'cr-chip-aviso' },
  agendada:  { rotulo: 'Agendada',              classe: 'cr-chip-ok' },
  sem_data:  { rotulo: 'Falta horímetro/KM',    classe: 'os-chip-info' },
  sem_plano: { rotulo: 'Sem preventiva',        classe: '' },
};
const _PL_STATUS_ORDEM = { vencida: 0, proxima: 1, agendada: 2, sem_data: 3, sem_plano: 4 };

function _plStatusFrota() {
  const hoje = _pl.dados.hoje;
  const porPlaca = {};
  for (const i of _pl.dados.itens) if (i.ativo !== false) (porPlaca[i.placa] ||= []).push(i);
  const ags = {};
  for (const a of _plAgendamentos()) if (a.data >= hoje && (!ags[a.placa] || a.data < ags[a.placa].data)) ags[a.placa] = a;
  const trinta = new Date(Date.parse(`${hoje}T12:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10);
  return (_pl.dados.frota || []).map((v) => {
    const its = porPlaca[v.placa] || [];
    const ag = ags[v.placa] || null;
    let status = 'sem_plano';
    if (its.some((i) => i.situacao === 'vencido')) status = 'vencida';
    else if (its.some((i) => i.situacao === 'proximo')) status = 'proxima';
    else if (ag || its.some((i) => i.previsto)) status = 'agendada';
    else if (its.length) status = 'sem_data';
    const prox = _plProxRevisao(v.placa);
    const cotar = its.map((i) => i.cotar).filter((d) => d && d >= hoje).sort()[0] || null;
    return { ...v, itens: its, ag, status, prox, cotar, feita: !!(v.ultimaFeita && v.ultimaFeita >= trinta) };
  });
}

function _plFrota() {
  const el = document.getElementById('plCorpo');
  const todos = _plStatusFrota();
  const b = _pl.busca.trim().toLowerCase();
  const daCat = todos.filter((v) => !_pl.categoria || (_pl.categoria === 'outro' ? ['outro', 'embarcacao'].includes(v.categoria) : v.categoria === _pl.categoria));
  const conta = (s) => daCat.filter((v) => (s === 'feita' ? v.feita : v.status === s)).length;
  const filtros = [
    { id: '', r: 'Todos', n: daCat.length }, { id: 'vencida', r: 'Vencidas', n: conta('vencida') },
    { id: 'proxima', r: 'Próximas (cotar)', n: conta('proxima') }, { id: 'agendada', r: 'Agendadas', n: conta('agendada') },
    { id: 'feita', r: 'Feitas (30 dias)', n: conta('feita') }, { id: 'sem_data', r: 'Falta horímetro/KM', n: conta('sem_data') },
    { id: 'sem_plano', r: 'Sem preventiva', n: conta('sem_plano') },
  ];
  const lista = daCat
    .filter((v) => !_pl.status || (_pl.status === 'feita' ? v.feita : v.status === _pl.status))
    .filter((v) => !b || `${veicBusca(v.placa)} ${v.tipo}`.toLowerCase().includes(b))
    .sort((x, y) => _PL_STATUS_ORDEM[x.status] - _PL_STATUS_ORDEM[y.status] || String(x.prox?.dia || x.ag?.data || '9').localeCompare(String(y.prox?.dia || y.ag?.data || '9')) || x.placa.localeCompare(y.placa));
  const pode = _pl.dados.podeGerir;
  const atual = (v) => {
    const u = v.uso || {};
    if (v.categoria === 'maquina') return u.horimetro != null ? `${_plNum(u.horimetro, 1)} h<div class="sub">${_crBr(u.horimetroData)} · ${_plNum(u.horasDia, 1)} h/dia${u.horasDiaFonte === 'padrao' ? ' (padrão)' : ''}</div>` : '<span class="sub">sem horímetro</span>';
    return u.km != null && u.kmFonte !== 'cadastro' ? `${_plNum(u.km)} km<div class="sub">${_crBr(u.kmData)}${u.kmDia ? ` · ${_plNum(u.kmDia)} km/dia` : ''}</div>` : '<span class="sub">sem KM</span>';
  };
  el.innerHTML = `
    <div class="cr-filtros" style="align-items:center;gap:.4rem;flex-wrap:wrap">
      ${filtros.map((f) => `<button class="cr-btn peq ${_pl.status === f.id ? 'principal' : ''}" style="flex:0 0 auto" data-st="${f.id}">${esc(f.r)} <b>${f.n}</b></button>`).join('')}
      <select id="plCat" style="min-height:34px;max-width:200px;margin-left:auto">
        <option value="">Todas as categorias</option>
        ${['maquina', 'caminhao', 'leve', 'outro'].map((c) => `<option value="${c}" ${_pl.categoria === c ? 'selected' : ''}>${esc(_PL_CAT[c])}</option>`).join('')}
      </select>
    </div>
    ${lista.length ? `<div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>Veículo</th><th>Atual</th><th>Próxima parada</th><th>Retorno agendado</th><th>Última feita</th><th>Status</th><th></th></tr></thead>
      <tbody>${lista.map((v) => {
        const s = _PL_STATUS_V[v.status];
        const prox = v.prox ? `<b>${_crBr(v.prox.dia)}</b>${v.prox.marco ? ` · ${esc(v.prox.marco)}` : ''}<div class="sub">${v.prox.kit.length} serviço(s)${v.cotar ? ` · cotar a partir de ${_crBr(v.cotar)}` : ''}</div>`
          : v.itens.length ? `<span class="sub">${v.itens.length} serviço(s) sem data</span>` : '—';
        return `<tr>
          <td>${veicHtml(v.placa)}<div class="sub">${esc(_PL_CAT[v.categoria] || v.tipo)}</div></td>
          <td>${atual(v)}</td>
          <td>${prox}</td>
          <td>${v.ag ? `<b>${_crBr(v.ag.data)}</b>${v.ag.obs ? `<div class="sub">${esc(v.ag.obs)}</div>` : ''}` : '—'}</td>
          <td>${v.ultimaFeita ? _crBr(v.ultimaFeita) : '—'}${v.feita ? ' <span class="cr-chip cr-chip-ok">feita</span>' : ''}</td>
          <td><span class="cr-chip ${s.classe}">${esc(s.rotulo)}</span></td>
          <td><div class="cr-acoes">
            ${v.itens.length ? `<button class="cr-btn peq" data-servs="${esc(v.placa)}">Serviços</button>` : ''}
            ${v.prox ? `<button class="cr-btn peq" data-kit="${esc(`${v.prox.dia}|parada|${v.placa}`)}">Ver o kit</button>` : ''}
            <button class="cr-btn peq" data-uso="${esc(v.placa)}">${v.categoria === 'maquina' ? 'Horímetro' : 'KM'}</button>
            ${pode && _pl.dados.agendamentos !== null ? `<button class="cr-btn peq" data-agendar="${esc(v.placa)}">Agendar retorno</button>` : ''}
          </div></td>
        </tr><tr class="plUsoForm" data-form="${esc(v.placa)}" hidden><td colspan="7"></td></tr>`;
      }).join('')}</tbody></table></div>`
    : '<div class="cr-vazio">Nenhum veículo com esse filtro.</div>'}`;
  el.querySelectorAll('[data-st]').forEach((bt) => bt.addEventListener('click', () => { _pl.status = bt.dataset.st; _plFrota(); }));
  document.getElementById('plCat').addEventListener('change', (e) => { _pl.categoria = e.target.value; _plFrota(); });
  el.querySelectorAll('[data-servs]').forEach((bt) => bt.addEventListener('click', () => { _pl.busca = bt.dataset.servs; _pl.filtro = ''; _pl.vista = 'servicos'; _plDesenhar(); }));
  el.querySelectorAll('[data-kit]').forEach((bt) => bt.addEventListener('click', () => {
    _pl.diaAberto = bt.dataset.kit; _pl.mes = bt.dataset.kit.slice(0, 7); _pl.vista = 'calendario'; _plDesenhar();
  }));
  el.querySelectorAll('[data-uso]').forEach((bt) => bt.addEventListener('click', () => _plUsoForm(bt.dataset.uso)));
  el.querySelectorAll('[data-agendar]').forEach((bt) => bt.addEventListener('click', () => {
    const linha = el.querySelector(`[data-form="${CSS.escape(bt.dataset.agendar)}"]`);
    linha.hidden = false;
    _plAgendarForm(bt.dataset.agendar, linha.firstElementChild);
  }));
}

// ---------------- Formulários ----------------

function _plForm(item = null) {
  const veics = (_os.opcoes?.veiculos) || [];
  const alvo = document.getElementById('manutSub');
  const v = item || { aviso_km: 1000, aviso_horas: 50, aviso_dias: 15 };
  const setores = [...new Set(veics.map((x) => x.setor).filter(Boolean))].sort();
  alvo.innerHTML = `
    <div class="os-topo"><button class="cr-btn peq" id="plVoltar">← Plano</button>
      <h3>${item ? `Editar: ${esc(veicCurto(item.placa))} · ${esc(item.servico)}` : 'Novo item do plano'}</h3></div>
    <form class="cr-form" id="plForm" novalidate style="max-width:820px">
      ${item ? '' : `<div class="pl-dica">Para cadastrar o <b>kit completo do fabricante</b> (ex.: PC CAT 320), use <b>Modelos por tipo → Aplicar a veículos</b>:
        você informa o horímetro e o sistema cria todos os serviços de uma vez. Este formulário é para um serviço avulso.
        <button type="button" class="cr-btn peq" id="plIrModelos">Ir para Modelos por tipo</button></div>`}
      <p class="cr-intro">Informe pelo menos um intervalo. Vence o que chegar primeiro (KM, horas ou dias).
        A última execução é a base do cálculo; depois, cada OS preventiva concluída atualiza sozinha.</p>
      <div class="cr-grade">
        ${item ? '' : `
        <div class="cr-campo cheio">
          <label>Veículos <span class="obr">*</span> <span class="cr-ajuda" id="plQtd"></span></label>
          <div class="cr-filtros" style="margin:0 0 .3rem">
            <input id="plFiltroPlaca" placeholder="Filtrar TAG, placa ou modelo" style="min-height:34px;max-width:220px">
            <select id="plSetor" style="min-height:34px;max-width:200px"><option value="">Marcar por setor…</option>${setores.map((s) => `<option>${esc(s)}</option>`).join('')}</select>
            <button type="button" class="cr-btn peq" id="plLimpar">Desmarcar</button>
          </div>
          <div class="pl-placas" id="plPlacas">${veics.map((x) =>
            `<label data-txt="${esc(`${veicBusca(x.placa)} ${x.setor}`.toLowerCase())}"><input type="checkbox" value="${esc(x.placa)}" data-setor="${esc(x.setor)}"> ${veicHtml(x.placa)}</label>`).join('')}</div>
        </div>`}
        <div class="cr-campo cheio">
          <label for="plServ">Nome da manutenção <span class="obr">*</span></label>
          <input id="plServ" name="servico" list="plServs" maxlength="150" value="${esc(v.servico || '')}" placeholder="Ex.: Revisão completa 10.000 km, Revisão 250 h, Troca de óleo">
          <datalist id="plServs">${_pl.dados.servicos.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
        </div>
        <div class="cr-campo"><label>A cada (KM)</label><input name="intervalo_km" type="number" min="1" inputmode="numeric" value="${esc(v.intervalo_km ?? '')}" placeholder="Ex.: 10000"></div>
        <div class="cr-campo"><label>Avisar quando faltarem (KM)</label><input name="aviso_km" type="number" min="1" inputmode="numeric" value="${esc(v.aviso_km ?? '')}"></div>
        <div class="cr-campo"><label>A cada (horas de horímetro)</label><input name="intervalo_horas" inputmode="decimal" value="${esc(v.intervalo_horas ?? '')}" placeholder="Máquinas, ex.: 250"></div>
        <div class="cr-campo"><label>Avisar quando faltarem (horas)</label><input name="aviso_horas" inputmode="decimal" value="${esc(v.aviso_horas ?? '')}"></div>
        <div class="cr-campo"><label>A cada (dias)</label><input name="intervalo_dias" type="number" min="1" inputmode="numeric" value="${esc(v.intervalo_dias ?? '')}" placeholder="Ex.: 180"></div>
        <div class="cr-campo"><label>Avisar quando faltarem (dias)</label><input name="aviso_dias" type="number" min="1" inputmode="numeric" value="${esc(v.aviso_dias ?? '')}"></div>
        <div class="cr-campo"><label>Última execução: data</label><input name="ultima_data" type="date" max="${esc(_pl.dados.hoje)}" value="${esc(v.ultima_data || '')}"></div>
        <div class="cr-campo"><label>Última execução: KM</label><input name="ultimo_km" type="number" min="0" inputmode="numeric" value="${esc(v.ultimo_km ?? '')}"></div>
        <div class="cr-campo"><label>Última execução: horímetro</label><input name="ultimo_horimetro" inputmode="decimal" value="${esc(v.ultimo_horimetro ?? '')}"></div>
        <div class="cr-campo"><label>Observação</label><input name="obs" maxlength="500" value="${esc(v.obs || '')}"></div>
        <div class="cr-campo cheio">
          <label>Lista de checagem desta manutenção <span class="cr-ajuda" id="plChkQtd"></span></label>
          <p class="cr-ajuda" style="margin:.1rem 0 .4rem">Tudo o que será verificado ou trocado nesta manutenção. Ao gerar a OS, a lista vai junto e cada item é marcado como feito na OS.</p>
          <ol class="pl-chk" id="plChk"></ol>
          <div class="cr-filtros" style="margin:.4rem 0 0;align-items:flex-end">
            <input id="plChkNovo" list="plChkSug" maxlength="200" placeholder="Ex.: Verificar pastilhas de freio" style="min-height:36px;flex:1;min-width:240px">
            <datalist id="plChkSug">${(_pl.dados.sugestoes || _pl.dados.servicos).map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
            <button type="button" class="cr-btn peq" id="plChkAdd">+ Adicionar</button>
            <select id="plChkModelo" style="min-height:36px;max-width:260px"><option value="">Copiar itens de um modelo…</option></select>
            <button type="button" class="cr-btn peq" id="plChkColar" title="Cole vários itens, um por linha">Colar vários</button>
          </div>
        </div>
      </div>
      <div id="plMsg"></div>
      <div class="cr-botoes">
        <button type="submit" class="cr-btn principal" id="plSalvar">${item ? 'Salvar' : 'Cadastrar no plano'}</button>
        ${item ? `<button type="button" class="cr-btn" id="plDesativar">${item.ativo === false ? 'Reativar' : 'Tirar do plano'}</button>` : ''}
      </div>
    </form>`;

  document.getElementById('plVoltar').addEventListener('click', () => _plDesenhar());
  // Lista de checagem
  const chk = Array.isArray(v.checklist) ? [...v.checklist] : [];
  const desenharChk = () => {
    const ol = document.getElementById('plChk');
    ol.innerHTML = chk.length ? chk.map((x, k) => `<li><span>${esc(x)}</span>
      <button type="button" class="cr-btn peq" data-chksub="${k}" title="Subir">↑</button>
      <button type="button" class="cr-btn peq" data-chktira="${k}" title="Tirar">✕</button></li>`).join('')
      : '<li class="vazio">Nenhum item ainda. Sem lista, a OS leva só o nome da manutenção.</li>';
    document.getElementById('plChkQtd').textContent = chk.length ? `${chk.length} item(ns)` : '';
    ol.querySelectorAll('[data-chktira]').forEach((b) => { b.onclick = () => { chk.splice(Number(b.dataset.chktira), 1); desenharChk(); }; });
    ol.querySelectorAll('[data-chksub]').forEach((b) => { b.onclick = () => { const k = Number(b.dataset.chksub); if (k > 0) { [chk[k - 1], chk[k]] = [chk[k], chk[k - 1]]; desenharChk(); } }; });
  };
  const incluir = (lista) => {
    for (const x of lista) {
      const s = String(x || '').trim();
      if (s && !chk.some((y) => y.toLowerCase() === s.toLowerCase())) chk.push(s.slice(0, 200));
    }
    desenharChk();
  };
  desenharChk();
  const novo = document.getElementById('plChkNovo');
  document.getElementById('plChkAdd').addEventListener('click', () => { incluir([novo.value]); novo.value = ''; novo.focus(); });
  novo.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); incluir([novo.value]); novo.value = ''; } });
  document.getElementById('plChkColar').addEventListener('click', () => {
    const txt = prompt('Cole os itens, um por linha:');
    if (txt) incluir(txt.split(/\r?\n/));
  });
  const selModelo = document.getElementById('plChkModelo');
  (async () => {
    try {
      if (!_pl.modelos) _pl.modelos = await api('/plano/modelos');
      selModelo.insertAdjacentHTML('beforeend', _pl.modelos.modelos.map((m) => `<option value="${m.id}">${esc(m.nome)}</option>`).join(''));
    } catch { selModelo.hidden = true; }
  })();
  selModelo.addEventListener('change', () => {
    const m = _pl.modelos?.modelos.find((x) => String(x.id) === selModelo.value);
    if (m && confirm(`Copiar os ${m.itens.length} itens de "${m.nome}" para a lista? Depois dá para tirar os que não forem desta manutenção.`)) incluir(m.itens.map((i) => i.servico));
    selModelo.value = '';
  });
  document.getElementById('plIrModelos')?.addEventListener('click', () => { _pl.vista = 'modelos'; _plDesenhar(); });
  const caixas = () => [...document.querySelectorAll('#plPlacas input')];
  const atualizaQtd = () => { const q = document.getElementById('plQtd'); if (q) q.textContent = `${caixas().filter((c) => c.checked).length} marcado(s)`; };
  document.getElementById('plPlacas')?.addEventListener('change', atualizaQtd);
  document.getElementById('plFiltroPlaca')?.addEventListener('input', (e) => {
    const t = e.target.value.trim().toLowerCase();
    document.querySelectorAll('#plPlacas label').forEach((l) => { l.style.display = !t || l.dataset.txt.includes(t) ? '' : 'none'; });
  });
  document.getElementById('plSetor')?.addEventListener('change', (e) => {
    caixas().forEach((c) => { if (c.dataset.setor === e.target.value) c.checked = true; });
    e.target.value = ''; atualizaQtd();
  });
  document.getElementById('plLimpar')?.addEventListener('click', () => { caixas().forEach((c) => { c.checked = false; }); atualizaQtd(); });
  atualizaQtd();

  document.getElementById('plDesativar')?.addEventListener('click', async (e) => {
    const ativo = item.ativo === false;
    if (!ativo && !confirm('Tirar este item do plano? Ele deixa de gerar alertas.')) return;
    await _plPost(`/plano/${item.id}/ativo`, { ativo }, e.target, document.getElementById('plMsg'));
  });
  document.getElementById('plForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const dados = Object.fromEntries(new FormData(e.target).entries());
    const msg = document.getElementById('plMsg');
    if (!item) {
      dados.placas = caixas().filter((c) => c.checked).map((c) => c.value);
      if (!dados.placas.length) { msg.innerHTML = '<div class="cr-msg erro">Marque pelo menos um veículo.</div>'; return; }
    }
    if (!String(dados.servico || '').trim()) { msg.innerHTML = '<div class="cr-msg erro">Informe o nome da manutenção.</div>'; return; }
    dados.checklist = chk;
    if (!dados.intervalo_km && !dados.intervalo_horas && !dados.intervalo_dias) {
      msg.innerHTML = '<div class="cr-msg erro">Informe pelo menos um intervalo (KM, horas ou dias).</div>'; return;
    }
    await _plPost(item ? `/plano/${item.id}/editar` : '/plano', dados, document.getElementById('plSalvar'), msg);
  });
}

function _plExecutado(item) {
  const alvo = document.getElementById('manutSub');
  alvo.innerHTML = `
    <div class="os-topo"><button class="cr-btn peq" id="plVoltar">← Plano</button>
      <h3>Registrar execução: ${esc(veicCurto(item.placa))} · ${esc(item.servico)}</h3></div>
    <form class="cr-form" id="plExecForm" novalidate>
      <p class="cr-intro">Use quando o serviço foi feito sem OS no sistema. Para os próximos, prefira “Gerar OS”: ao concluir a OS o plano se renova sozinho.</p>
      <div class="cr-grade">
        <div class="cr-campo"><label>Data <span class="obr">*</span></label><input name="data" type="date" max="${esc(_pl.dados.hoje)}" value="${esc(_pl.dados.hoje)}"></div>
        <div class="cr-campo"><label>KM</label><input name="km" type="number" min="0" inputmode="numeric" value="${esc(item.uso?.km ?? '')}"></div>
        <div class="cr-campo"><label>Horímetro</label><input name="horimetro" inputmode="decimal" value="${esc(item.uso?.horimetro ?? '')}"></div>
      </div>
      <div id="plMsg"></div>
      <div class="cr-botoes"><button class="cr-btn principal" type="submit" id="plSalvar">Registrar</button></div>
    </form>`;
  document.getElementById('plVoltar').addEventListener('click', () => _plDesenhar());
  document.getElementById('plExecForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await _plPost(`/plano/${item.id}/executado`, Object.fromEntries(new FormData(e.target).entries()),
      document.getElementById('plSalvar'), document.getElementById('plMsg'));
  });
}

async function _plPost(rota, corpo, botao, msg) {
  botao.disabled = true;
  msg.innerHTML = '';
  try {
    await api(rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    await renderPlano();
  } catch (err) {
    msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`;
    botao.disabled = false;
  }
}

// ---------------- Horímetro e KM (uso de cada veículo) ----------------

const _plNum = (v, casas = 0) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: casas }));
const _PL_FONTE = { leitura: 'informado na tela', abastecimento: 'abastecimento', cadastro: 'cadastro' };

async function _plVeiculos(recarregar = false) {
  const el = document.getElementById('plCorpo');
  if (!_pl.uso || recarregar) {
    el.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando os veículos…</div>';
    try { _pl.uso = await api('/plano/uso'); } catch (err) { el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  }
  const b = _pl.busca.trim().toLowerCase();
  const lista = _pl.uso.veiculos
    .filter((v) => !_pl.soPlano || v.itens > 0 || b)
    .filter((v) => !b || `${veicBusca(v.placa)} ${v.tipo}`.toLowerCase().includes(b));
  const media = (inf, calc, un, padrao) => inf != null
    ? `<b>${_plNum(inf, 1)} ${un}</b><div class="sub">informada${calc != null ? ` · calculada ${_plNum(calc, 1)}` : ''}</div>`
    : padrao ? `${_plNum(padrao, 1)} ${un}<div class="sub">padrão das máquinas</div>`
    : calc != null ? `${_plNum(calc, 1)} ${un}<div class="sub">calculada (60 dias)</div>` : '<span class="sub">sem média</span>';
  const leitura = (val, data, fonte, un) => val == null ? '—'
    : `${_plNum(val, 1)} ${un}<div class="sub">${esc(_PL_FONTE[fonte] || '')}${data ? ` · ${_crBr(data)}` : ''}</div>`;
  el.innerHTML = `
    <p class="cr-intro">Atualize o horímetro (máquinas) ou o KM (caminhões e carros) sempre que tiver a leitura: a previsão do plano e o calendário se corrigem na hora.
      A <b>média por dia</b> informada aqui vale mais que a calculada pelo abastecimento.</p>
    <label class="cr-ajuda" style="display:flex;gap:.4rem;align-items:center;margin-bottom:.5rem"><input type="checkbox" id="plSoPlano" ${_pl.soPlano ? 'checked' : ''} style="width:auto;min-height:0"> Só veículos que já têm plano</label>
    ${lista.length ? `<div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>Veículo</th><th>Horímetro atual</th><th>Horas por dia</th><th>KM atual</th><th>KM por dia</th><th>Próxima revisão (kit)</th><th></th></tr></thead>
      <tbody>${lista.map((v) => {
        const u = v.uso || {};
        return `<tr>
          <td>${veicHtml(v.placa)}<div class="sub">${esc(v.tipo || '')}</div></td>
          <td>${leitura(u.horimetro, u.horimetroData, u.horimetroFonte, 'h')}</td>
          <td>${media(u.horasDiaInformado, u.horasDiaCalc, 'h', u.horasDiaFonte === 'padrao' ? u.horasDia : null)}</td>
          <td>${u.kmFonte === 'cadastro' ? `<span class="sub">${_plNum(u.km)} (cadastro)</span>` : leitura(u.km, u.kmData, u.kmFonte, 'km')}</td>
          <td>${media(u.kmDiaInformado, u.kmDiaCalc, 'km')}</td>
          <td>${_plProxRevisaoHtml(v.placa, v.itens)}</td>
          <td><button class="cr-btn peq" data-uso="${esc(v.placa)}">Atualizar</button></td>
        </tr><tr class="plUsoForm" data-form="${esc(v.placa)}" hidden><td colspan="7"></td></tr>`;
      }).join('')}</tbody></table></div>`
    : `<div class="cr-vazio">${_pl.soPlano ? 'Nenhum veículo com plano ainda. Desmarque a opção acima para ver todos, ou aplique um modelo na aba “Modelos por tipo”.' : 'Nenhum veículo encontrado.'}</div>`}`;
  document.getElementById('plSoPlano').addEventListener('change', (e) => { _pl.soPlano = e.target.checked; _plVeiculos(); });
  el.querySelectorAll('[data-uso]').forEach((bt) => bt.addEventListener('click', () => _plUsoForm(bt.dataset.uso)));
  el.querySelectorAll('[data-kit]').forEach((bt) => bt.addEventListener('click', () => {
    const [dia] = bt.dataset.kit.split('|');
    _pl.diaAberto = bt.dataset.kit; _pl.mes = dia.slice(0, 7); _pl.vista = 'calendario';
    _plDesenhar();
  }));
}

/** Próxima revisão do veículo: só os serviços do marco mais próximo (ex.: 500 h), mais os vencidos. */
function _plProxRevisao(placa) {
  const hoje = _pl.dados?.hoje;
  const itens = (_pl.dados?.itens || []).filter((i) => i.placa === placa && i.previsto);
  if (!itens.length) return null;
  const dia = (i) => (i.previsto < hoje ? hoje : i.previsto);
  const primeiro = itens.map(dia).sort()[0];
  const kit = itens.filter((i) => dia(i) === primeiro);
  const gat = kit[0].gatilhos.find((g) => !g.semBase && g.tipo !== 'dias' && g.previsto) || {};
  return { dia: primeiro, kit, marco: gat.tipo === 'horas' ? `${Number(gat.proximo).toLocaleString('pt-BR')} h` : gat.tipo === 'km' ? `${Number(gat.proximo).toLocaleString('pt-BR')} km` : '' };
}

function _plProxRevisaoHtml(placa, qtdItens) {
  if (!qtdItens) return '<span class="sub">sem plano</span>';
  const r = _plProxRevisao(placa);
  if (!r) return `<span class="sub">${qtdItens} serviço(s) no plano; sem data (informe o horímetro/KM e a média por dia)</span>`;
  const venc = r.kit.some((i) => i.situacao === 'vencido');
  return `<b style="${venc ? 'color:var(--alerta)' : ''}">${_crBr(r.dia)}</b>${r.marco ? ` · ${esc(r.marco)}` : ''}
    <div class="sub">${r.kit.length} serviço(s)${venc ? ' · vencida' : ''}</div>
    <button class="cr-btn peq" data-kit="${esc(`${r.dia}|parada|${placa}`)}" title="${esc(r.kit.map((i) => i.servico).join('\n'))}">Ver o kit</button>`;
}

function _plUsoForm(placa) {
  const v = (_pl.uso?.veiculos || []).find((x) => x.placa === placa) || (_pl.dados.frota || []).find((x) => x.placa === placa);
  const u = v?.uso || {};
  const linha = document.querySelector(`[data-form="${CSS.escape(placa)}"]`);
  if (!linha) return;
  if (!linha.hidden && linha.querySelector('.plUsoF')) { linha.hidden = true; return; }
  const gestor = _pl.dados.podeGerir;
  const hoje = _pl.dados.hoje;
  const semBase = _pl.dados.itens.filter((i) => i.placa === placa && i.ativo !== false
    && ((i.intervalo_horas && i.ultimo_horimetro == null) || (i.intervalo_km && i.ultimo_km == null))).length;
  const maquina = (v?.categoria || u.categoria) === 'maquina';
  linha.hidden = false;
  linha.firstElementChild.innerHTML = `
    <form class="cr-grade plUsoF" novalidate>
      <div class="cr-campo"><label>Data da leitura</label><input name="data" type="date" max="${esc(hoje)}" value="${esc(hoje)}"></div>
      <div class="cr-campo"><label>Horímetro (h)</label><input name="horimetro" inputmode="decimal" placeholder="${esc(u.horimetro ?? 'Ex.: 435')}"></div>
      <div class="cr-campo"><label>KM</label><input name="km" type="number" min="0" inputmode="numeric" placeholder="${esc(u.kmFonte !== 'cadastro' ? (u.km ?? '') : '')}"></div>
      ${gestor ? `
      <div class="cr-campo"><label>Média: horas por dia${maquina ? ' (vazio = 8 h)' : ''}</label><input name="horas_dia" inputmode="decimal" value="${esc(u.horasDiaInformado ?? '')}" placeholder="${esc(maquina ? '8' : (u.horasDiaCalc ?? 'Ex.: 8'))}"></div>
      <div class="cr-campo"><label>Média: KM por dia</label><input name="km_dia" inputmode="decimal" value="${esc(u.kmDiaInformado ?? '')}" placeholder="${esc(u.kmDiaCalc ?? 'Ex.: 120')}"></div>` : ''}
      <div class="cr-campo" style="align-self:end"><button class="cr-btn principal" type="submit">Salvar</button></div>
      ${semBase ? `<label class="cr-campo cheio cr-ajuda" style="display:flex;gap:.4rem;align-items:center;flex-direction:row">
        <input type="checkbox" name="aplicar_base" value="1" checked style="width:auto;min-height:0">
        Usar esta leitura como base dos ${semBase} serviço(s) sem última execução (considera as revisões anteriores em dia; os de “primeiras horas” que já passaram saem do plano)</label>` : ''}
      <div class="cr-campo cheio plUsoMsg"></div>
    </form>`;
  const f = linha.querySelector('form');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f).entries());
    const msg = f.querySelector('.plUsoMsg');
    const bt = f.querySelector('button');
    bt.disabled = true; msg.innerHTML = '';
    try {
      const post = (rota, corpo) => api(rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
      if (d.horimetro || d.km) await post('/plano/leitura', { placa, data: d.data, horimetro: d.horimetro, km: d.km, aplicar_base: !!d.aplicar_base });
      const mudouMedia = gestor && (String(d.horas_dia ?? '') !== String(u.horasDiaInformado ?? '') || String(d.km_dia ?? '') !== String(u.kmDiaInformado ?? ''));
      if (mudouMedia) await post('/plano/media', { placa, horas_dia: d.horas_dia, km_dia: d.km_dia });
      if (!d.horimetro && !d.km && !mudouMedia) { msg.innerHTML = '<div class="cr-msg erro">Informe o horímetro, o KM ou a média.</div>'; bt.disabled = false; return; }
      [_pl.dados, _pl.checagem] = await Promise.all([api('/plano'), _chkResumo()]); // recalcula o plano com a nova leitura
      _pl.uso = null;
      _plCorpo();
    } catch (err) { msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`; bt.disabled = false; }
  });
}

// ---------------- Modelos por tipo de veículo ----------------

const _PL_TIPO_ITEM = { preventiva: 'Preventiva (entra no plano)', diaria: 'Checagem diária', condicao: 'Quando necessário' };

async function _plModelos(recarregar = false) {
  const el = document.getElementById('plCorpo');
  if (!_pl.modelos || recarregar) {
    el.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando os modelos…</div>';
    try { _pl.modelos = await api('/plano/modelos'); } catch (err) { el.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  }
  const { modelos, podeGerir } = _pl.modelos;
  const conta = (m, tipo) => m.itens.filter((i) => i.tipo === tipo).length;
  el.innerHTML = `
    <div class="os-topo" style="margin-top:0">
      <p class="cr-intro" style="margin:0;flex:1">Cada modelo é a lista de serviços de um tipo de máquina ou veículo (ex.: escavadeira, retroescavadeira, trator, caminhão).
        “Aplicar a veículos” cria os serviços preventivos no plano de cada placa escolhida.</p>
      ${podeGerir ? '<button class="cr-btn principal" id="plModNovo" style="flex:0 0 auto">+ Novo modelo</button>' : ''}
    </div>
    ${modelos.length ? `<div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>Modelo</th><th>Tipo de veículo</th><th>Serviços</th><th>Aplicado em</th><th></th></tr></thead>
      <tbody>${modelos.map((m) => `<tr>
        <td><b>${esc(m.nome)}</b><div class="sub">por ${m.medida === 'km' ? 'KM' : m.medida === 'dias' ? 'tempo' : 'horímetro'}${m.obs ? ` · ${esc(m.obs)}` : ''}</div></td>
        <td>${esc(m.tipo_veiculo || '—')}</td>
        <td>${conta(m, 'preventiva')} preventivos<div class="sub">${conta(m, 'diaria')} diários · ${conta(m, 'condicao')} quando necessário</div></td>
        <td>${m.placas.length ? esc(m.placas.map(veicCodigo).join(', ')) : '—'}</td>
        <td><div class="cr-acoes">
          <button class="cr-btn peq" data-modver="${m.id}">${podeGerir ? 'Ver / editar' : 'Ver'}</button>
          ${podeGerir ? `<button class="cr-btn peq" data-modapl="${m.id}">Aplicar a veículos</button>` : ''}
        </div></td></tr>`).join('')}</tbody></table></div>`
    : '<div class="cr-vazio">Nenhum modelo ainda.</div>'}`;
  const porId = (id) => modelos.find((m) => String(m.id) === String(id));
  document.getElementById('plModNovo')?.addEventListener('click', () => _plModeloForm(null));
  el.querySelectorAll('[data-modver]').forEach((b) => b.addEventListener('click', () => _plModeloForm(porId(b.dataset.modver))));
  el.querySelectorAll('[data-modapl]').forEach((b) => b.addEventListener('click', () => _plAplicar(porId(b.dataset.modapl))));
}

function _plModeloForm(m) {
  const pode = _pl.modelos.podeGerir;
  const alvo = document.getElementById('manutSub');
  const mod = m || { nome: '', tipo_veiculo: '', medida: 'horas', obs: '', itens: [] };
  const tipos = [...new Set((_pl.uso?.veiculos || []).map((v) => v.tipo).filter(Boolean))].sort();
  const linha = (i = {}) => `<tr data-id="${esc(i.id ?? '')}">
    <td><input class="mi-serv" maxlength="150" value="${esc(i.servico || '')}" ${pode ? '' : 'disabled'}></td>
    <td><input class="mi-grupo" maxlength="80" value="${esc(i.grupo || '')}" placeholder="Ex.: Cada 500 horas" ${pode ? '' : 'disabled'}></td>
    <td><select class="mi-tipo" ${pode ? '' : 'disabled'}>${Object.entries(_PL_TIPO_ITEM).map(([k, r]) => `<option value="${k}" ${(i.tipo || 'preventiva') === k ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></td>
    <td><input class="mi-h" inputmode="decimal" value="${esc(i.intervalo_horas ?? '')}" size="6" ${pode ? '' : 'disabled'}></td>
    <td><input class="mi-km" inputmode="numeric" value="${esc(i.intervalo_km ?? '')}" size="7" ${pode ? '' : 'disabled'}></td>
    <td><input class="mi-d" inputmode="numeric" value="${esc(i.intervalo_dias ?? '')}" size="5" ${pode ? '' : 'disabled'}></td>
    <td style="text-align:center"><input type="checkbox" class="mi-unico" ${i.unico ? 'checked' : ''} ${pode ? '' : 'disabled'} style="width:auto;min-height:0"></td>
    <td>${pode ? '<button type="button" class="cr-btn peq mi-tirar" title="Tirar o serviço">✕</button>' : ''}</td></tr>`;
  alvo.innerHTML = `
    <div class="os-topo"><button class="cr-btn peq" id="plVoltar">← Modelos</button>
      <h3>${m ? esc(m.nome) : 'Novo modelo de plano'}</h3></div>
    <form class="cr-form" id="plModF" novalidate style="max-width:none">
      <div class="cr-grade">
        <div class="cr-campo"><label>Nome <span class="obr">*</span></label><input name="nome" maxlength="120" value="${esc(mod.nome)}" placeholder="Ex.: Retroescavadeira CAT 416" ${pode ? '' : 'disabled'}></div>
        <div class="cr-campo"><label>Tipo de veículo</label><input name="tipo_veiculo" list="plTipos" maxlength="60" value="${esc(mod.tipo_veiculo || '')}" placeholder="Ex.: RETROESCAVADEIRA" ${pode ? '' : 'disabled'}>
          <datalist id="plTipos">${tipos.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
        <div class="cr-campo"><label>Conta por</label><select name="medida" ${pode ? '' : 'disabled'}>
          <option value="horas" ${mod.medida === 'horas' ? 'selected' : ''}>Horímetro (máquinas)</option>
          <option value="km" ${mod.medida === 'km' ? 'selected' : ''}>KM (caminhões e carros)</option>
          <option value="dias" ${mod.medida === 'dias' ? 'selected' : ''}>Tempo (dias)</option></select></div>
        <div class="cr-campo"><label>Observação</label><input name="obs" maxlength="500" value="${esc(mod.obs || '')}" ${pode ? '' : 'disabled'}></div>
      </div>
      <p class="cr-ajuda">Intervalo: preencha horas, KM e/ou dias (vence o que chegar primeiro). “Só uma vez” = serviço das primeiras horas (amaciamento).
        Checagens diárias (10 h) vão só para o celular do operador; “quando necessário” não entra no calendário nem na OS sozinho.</p>
      <div class="tabela-wrap"><table class="cr-tabela" id="plModItens">
        <thead><tr><th>Serviço</th><th>Grupo</th><th>Tipo</th><th>Horas</th><th>KM</th><th>Dias</th><th>Só uma vez</th><th></th></tr></thead>
        <tbody>${(mod.itens.length ? mod.itens : [{}]).map(linha).join('')}</tbody></table></div>
      ${pode ? `<div class="pl-dica" style="margin-top:.6rem">📄 <b>Tem os serviços numa planilha?</b> Uma linha por serviço, com o nome e a cada quantas horas (máquinas) ou KM (veículos).
        <label class="cr-btn peq" style="cursor:pointer">Importar planilha<input type="file" id="plModArq" accept=".xlsx,.xls,.csv" hidden></label>
        <a class="cr-btn peq" id="plModExemplo" href="#">Baixar planilha modelo</a>
        <div id="plModImp"></div></div>` : ''}
      ${pode ? `<div class="cr-botoes"><button type="button" class="cr-btn" id="plModMais">+ Serviço</button>
        <span style="flex:1"></span><button type="submit" class="cr-btn principal" id="plModSalvar">Salvar modelo</button></div>` : ''}
      <div id="plMsg"></div>
    </form>`;
  document.getElementById('plVoltar').addEventListener('click', () => { _pl.vista = 'modelos'; _plDesenhar(); });
  const corpo = document.querySelector('#plModItens tbody');
  const ligarTirar = () => corpo.querySelectorAll('.mi-tirar').forEach((b) => { b.onclick = () => b.closest('tr').remove(); });
  ligarTirar();
  document.getElementById('plModMais')?.addEventListener('click', () => { corpo.insertAdjacentHTML('beforeend', linha()); ligarTirar(); corpo.lastElementChild.querySelector('input').focus(); });
  const medidaAtual = () => document.querySelector('#plModF [name="medida"]').value;
  document.getElementById('plModExemplo')?.addEventListener('click', (e) => {
    e.preventDefault();
    location.href = `/api/frota/plano/modelos/planilha-exemplo?medida=${medidaAtual() === 'km' ? 'km' : 'horas'}`;
  });
  document.getElementById('plModArq')?.addEventListener('change', async (e) => {
    const arq = e.target.files[0]; e.target.value = '';
    const msg = document.getElementById('plModImp');
    if (!arq) return;
    msg.innerHTML = '<span class="spinner"></span> Lendo a planilha…';
    try {
      const base64 = await new Promise((ok, erro) => {
        const fr = new FileReader();
        fr.onload = () => ok(String(fr.result).split(',')[1] || '');
        fr.onerror = () => erro(new Error('Não consegui ler o arquivo.'));
        fr.readAsDataURL(arq);
      });
      const r = await api('/plano/modelos/ler-planilha', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base64, medida: medidaAtual() }) });
      if (!r.itens.length) { msg.innerHTML = `<div class="cr-msg erro">${esc(r.avisos.join(' ') || 'Nenhum serviço encontrado.')}</div>`; return; }
      // Mesmo nome de serviço: atualiza a linha; senão, entra no fim. Linhas vazias saem.
      const chave = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
      corpo.querySelectorAll('tr').forEach((tr) => { if (!tr.querySelector('.mi-serv').value.trim()) tr.remove(); });
      const porNome = new Map([...corpo.querySelectorAll('tr')].map((tr) => [chave(tr.querySelector('.mi-serv').value), tr]));
      let novos = 0; let atual = 0;
      for (const it of r.itens) {
        const tr = porNome.get(chave(it.servico));
        if (tr) {
          tr.querySelector('.mi-h').value = it.intervalo_horas ?? ''; tr.querySelector('.mi-km').value = it.intervalo_km ?? '';
          tr.querySelector('.mi-d').value = it.intervalo_dias ?? ''; tr.querySelector('.mi-tipo').value = it.tipo;
          if (it.grupo) tr.querySelector('.mi-grupo').value = it.grupo;
          tr.querySelector('.mi-unico').checked = !!it.unico;
          tr.classList.add('pl-importado'); atual += 1;
        } else {
          corpo.insertAdjacentHTML('beforeend', linha(it)); corpo.lastElementChild.classList.add('pl-importado'); novos += 1;
        }
      }
      ligarTirar();
      msg.innerHTML = `<div class="cr-msg ok">${r.itens.length} serviço(s) lido(s): ${novos} novo(s), ${atual} atualizado(s) (em destaque na tabela). Confira e clique em <b>Salvar modelo</b>.</div>
        ${r.avisos.length ? `<div class="cr-ajuda">${r.avisos.slice(0, 8).map(esc).join('<br>')}${r.avisos.length > 8 ? `<br>… e mais ${r.avisos.length - 8} aviso(s).` : ''}</div>` : ''}`;
    } catch (err) {
      msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`;
    }
  });
  document.getElementById('plModF').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target).entries());
    d.id = m?.id || null;
    d.itens = [...corpo.querySelectorAll('tr')].map((tr) => ({
      id: tr.dataset.id || null,
      servico: tr.querySelector('.mi-serv').value, grupo: tr.querySelector('.mi-grupo').value, tipo: tr.querySelector('.mi-tipo').value,
      intervalo_horas: tr.querySelector('.mi-h').value, intervalo_km: tr.querySelector('.mi-km').value, intervalo_dias: tr.querySelector('.mi-d').value,
      unico: tr.querySelector('.mi-unico').checked,
    })).filter((x) => x.servico.trim());
    const bt = document.getElementById('plModSalvar');
    bt.disabled = true;
    try {
      await api('/plano/modelos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
      _pl.vista = 'modelos'; _plDesenhar(); _plModelos(true);
    } catch (err) {
      document.getElementById('plMsg').innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`;
      bt.disabled = false;
    }
  });
}

async function _plAplicar(m) {
  const alvo = document.getElementById('manutSub');
  if (!_pl.uso) {
    alvo.innerHTML = '<div class="estado-global"><span class="spinner"></span> Carregando os veículos…</div>';
    try { _pl.uso = await api('/plano/uso'); } catch (err) { alvo.innerHTML = `<div class="aviso-erro">⚠️ ${esc(err.message)}</div>`; return; }
  }
  const veics = [..._pl.uso.veiculos].sort((a, b) =>
    ((b.tipo === m.tipo_veiculo) - (a.tipo === m.tipo_veiculo)) || a.placa.localeCompare(b.placa));
  const porKm = m.medida === 'km';
  const prev = m.itens.filter((i) => i.tipo === 'preventiva').length;
  alvo.innerHTML = `
    <div class="os-topo"><button class="cr-btn peq" id="plVoltar">← Modelos</button>
      <h3>Aplicar “${esc(m.nome)}”</h3></div>
    <form class="cr-form" id="plAplF" novalidate style="max-width:900px">
      <p class="cr-intro">Marque os veículos e confira o ${porKm ? 'KM' : 'horímetro'} atual de cada um: é a base para calcular quando cada um dos ${prev} serviços vence.
        Serviços que o veículo já tem por este modelo não são duplicados.</p>
      <div class="cr-campo cheio">
        <label>Como tratar as revisões anteriores?</label>
        <label class="cr-ajuda" style="display:flex;gap:.4rem;align-items:center"><input type="radio" name="base" value="em_dia" checked style="width:auto;min-height:0">
          Considerar que estão em dia (a próxima de cada serviço é o próximo múltiplo do intervalo; ex.: com 435 h, a de 500 h vence em 500 h)</label>
        <label class="cr-ajuda" style="display:flex;gap:.4rem;align-items:center"><input type="radio" name="base" value="vazio" style="width:auto;min-height:0">
          Não sei: deixar sem a última execução (informo depois em cada serviço)</label>
      </div>
      <div class="cr-filtros" style="margin:.6rem 0 .3rem"><input id="plAplFiltro" placeholder="Filtrar TAG, placa, modelo ou tipo" style="min-height:34px;max-width:260px"></div>
      <div class="tabela-wrap" style="max-height:420px;overflow:auto"><table class="cr-tabela">
        <thead><tr><th></th><th>Veículo</th><th>Tipo</th><th>${porKm ? 'KM atual' : 'Horímetro atual'}</th></tr></thead>
        <tbody>${veics.map((v) => {
          const u = v.uso || {};
          const atual = porKm ? (u.kmFonte !== 'cadastro' ? u.km : '') : u.horimetro;
          const aplicado = m.placas.includes(v.placa);
          return `<tr data-txt="${esc(`${veicBusca(v.placa)} ${v.tipo}`.toLowerCase())}">
            <td><input type="checkbox" class="aplV" value="${esc(v.placa)}" style="width:auto;min-height:0"></td>
            <td>${veicHtml(v.placa)}${aplicado ? '<div class="sub">já tem este modelo</div>' : ''}</td>
            <td>${esc(v.tipo || '')}</td>
            <td><input class="aplVal" inputmode="decimal" value="${esc(atual ?? '')}" size="9" placeholder="${porKm ? 'KM' : 'horas'}"></td></tr>`;
        }).join('')}</tbody></table></div>
      <div id="plMsg"></div>
      <div class="cr-botoes"><button type="submit" class="cr-btn principal" id="plAplSalvar">Aplicar</button></div>
    </form>`;
  document.getElementById('plVoltar').addEventListener('click', () => { _pl.vista = 'modelos'; _plDesenhar(); });
  document.getElementById('plAplFiltro').addEventListener('input', (e) => {
    const t = e.target.value.trim().toLowerCase();
    alvo.querySelectorAll('tr[data-txt]').forEach((tr) => { tr.style.display = !t || tr.dataset.txt.includes(t) ? '' : 'none'; });
  });
  document.getElementById('plAplF').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = document.getElementById('plMsg');
    const escolhidos = [...alvo.querySelectorAll('.aplV')].filter((c) => c.checked).map((c) => {
      const val = c.closest('tr').querySelector('.aplVal').value.trim();
      return porKm ? { placa: c.value, km: val } : { placa: c.value, horimetro: val };
    });
    if (!escolhidos.length) { msg.innerHTML = '<div class="cr-msg erro">Marque pelo menos um veículo.</div>'; return; }
    const base = new FormData(e.target).get('base');
    const semValor = escolhidos.filter((x) => !(porKm ? x.km : x.horimetro)).map((x) => x.placa);
    if (base === 'em_dia' && semValor.length && !confirm(`Sem ${porKm ? 'KM' : 'horímetro'} atual: ${semValor.join(', ')}. Esses ficam sem base. Continuar?`)) return;
    const bt = document.getElementById('plAplSalvar');
    bt.disabled = true; msg.innerHTML = '';
    try {
      const r = await api(`/plano/modelos/${m.id}/aplicar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ veiculos: escolhidos, base }) });
      alert(`${r.criados} serviço(s) criados no plano.${r.pulados ? ` ${r.pulados} já existiam ou já passaram (só uma vez).` : ''}`);
      _pl.uso = null; _pl.modelos = null; _pl.vista = 'calendario';
      await renderPlano();
    } catch (err) { msg.innerHTML = `<div class="cr-msg erro">${esc(err.message)}</div>`; bt.disabled = false; }
  });
}
