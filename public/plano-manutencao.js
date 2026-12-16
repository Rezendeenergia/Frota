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
  vista: 'lista',     // lista | calendario
  mes: null,          // 'AAAA-MM' do calendário
};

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
    .pl-cal { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
    .pl-cal .cab { font: 600 .72rem var(--f-texto); color: var(--texto-3); text-transform: uppercase; text-align: center; padding: .3rem 0; }
    .pl-dia { min-height: 92px; background: var(--sup); border: 1px solid var(--linha); border-radius: var(--raio-p); padding: .3rem .35rem; font-size: .74rem; overflow: hidden; }
    .pl-dia.fora { opacity: .4; }
    .pl-dia.hoje { border-color: var(--laranja); box-shadow: 0 0 0 1px var(--laranja) inset; }
    .pl-dia .d { font-weight: 700; color: var(--texto-3); margin-bottom: .2rem; }
    .pl-ev { display: block; border-radius: 4px; padding: .1rem .3rem; margin-bottom: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      background: var(--ok-fundo); color: var(--ok); cursor: default; }
    .pl-ev.proximo { background: var(--aviso-fundo); color: var(--aviso); }
    .pl-ev.vencido { background: var(--alerta-fundo); color: var(--alerta); }
    .pl-calnav { display: flex; gap: .5rem; align-items: center; margin-bottom: .6rem; }
    .pl-calnav b { font-family: var(--f-titulo); font-size: 1rem; min-width: 150px; text-align: center; text-transform: capitalize; }
    .pl-atras { background: var(--alerta-fundo); color: var(--alerta); border-radius: var(--raio-p); padding: .6rem .8rem; font-size: .84rem; margin-bottom: .8rem; }
    .pl-gat { white-space: nowrap; }
    .pl-placas { max-height: 220px; overflow: auto; border: 1px solid var(--linha-forte); border-radius: var(--raio-p); padding: .4rem .6rem; background: var(--fundo);
      display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: .15rem .6rem; }
    .pl-placas label { display: flex; gap: .35rem; align-items: center; font-size: .84rem; font-weight: 500; color: var(--texto); }
    .pl-placas input { min-height: 0 !important; width: auto !important; }
    @media (max-width: 640px) { .pl-dia { min-height: 56px; font-size: .66rem; } }
  `;
  document.head.appendChild(st);
}

async function renderPlano() {
  _plEstilo();
  const alvo = document.getElementById('manutSub');
  alvo.innerHTML = '<div class="estado-global"><span class="spinner"></span> Calculando o plano…</div>';
  try {
    // lista de veículos (para o formulário) vem das opções das OS
    if (!_os.opcoes) _os.opcoes = await api('/os/opcoes');
    _pl.dados = await api('/plano');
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
  document.getElementById('manutSub').innerHTML = `
    <div class="os-topo">
      <h3>Plano de manutenção</h3>
      <span style="flex:1"></span>
      <div class="cr-abas" style="margin:0">
        <button class="cr-aba ${_pl.vista === 'lista' ? 'ativa' : ''}" data-vista="lista">Lista</button>
        <button class="cr-aba ${_pl.vista === 'calendario' ? 'ativa' : ''}" data-vista="calendario">Calendário</button>
      </div>
      ${podeGerir ? `<button class="cr-btn peq" id="plAlerta" title="Envia agora o e-mail de vencidas e próximas">Enviar alerta</button>
        <button class="cr-btn principal" id="plNovo" style="flex:0 0 auto">+ Novo item</button>` : ''}
    </div>
    <div class="os-cards">${cards.map((c) =>
      `<button class="os-card ${_pl.filtro === c.id ? 'ativo' : ''}" data-f="${c.id}"><div class="n">${c.n}</div><div class="r">${esc(c.r)}</div></button>`).join('')}</div>
    <div class="cr-filtros">
      <div class="cr-campo"><label>Buscar placa ou serviço</label><input id="plBusca" value="${esc(_pl.busca)}" placeholder="Ex.: QCP2G44 ou óleo" size="24"></div>
    </div>
    <div id="plCorpo"></div>`;
  document.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => { _pl.filtro = b.dataset.f; _plDesenhar(); }));
  document.querySelectorAll('[data-vista]').forEach((b) => b.addEventListener('click', () => { _pl.vista = b.dataset.vista; _plDesenhar(); }));
  document.getElementById('plBusca').addEventListener('input', (e) => { _pl.busca = e.target.value; _plCorpo(); });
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

function _plFiltrados() {
  const b = _pl.busca.trim().toLowerCase();
  return _pl.dados.itens
    .filter((i) => !_pl.filtro ? true : _pl.filtro === 'atencao' ? ['vencido', 'proximo'].includes(i.situacao) : i.situacao === _pl.filtro)
    .filter((i) => !b || i.placa.toLowerCase().includes(b) || i.servico.toLowerCase().includes(b) || (i.veiculo?.modelo || '').toLowerCase().includes(b))
    .sort((a, b2) => (_PL_ORDEM[a.situacao] - _PL_ORDEM[b2.situacao]) || String(a.previsto || '9').localeCompare(String(b2.previsto || '9')) || a.placa.localeCompare(b2.placa));
}

function _plCorpo() {
  if (_pl.vista === 'calendario') return _plCalendario();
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
    return `<div class="pl-gat">${esc(t.texto)} <span class="sub">(${esc(f)})</span></div>`;
  }).join('');
  el.innerHTML = `
    <div class="tabela-wrap"><table class="cr-tabela">
      <thead><tr><th>Placa</th><th>Serviço</th><th>A cada</th><th>Última</th><th>Próxima</th><th>Previsto</th><th>Situação</th><th></th></tr></thead>
      <tbody>${lista.map((i) => {
        const s = _PL_SIT[i.situacao] || { rotulo: i.situacao, classe: '' };
        const acoes = [];
        if (i.os_aberta_id) acoes.push(`<button class="cr-btn peq" data-veros="${i.os_aberta_id}">Ver OS</button>`);
        else if (g) acoes.push(`<button class="cr-btn peq" data-gerar="${i.id}">Gerar OS</button>`);
        if (g) acoes.push(`<button class="cr-btn peq" data-exec="${i.id}" title="Registrar uma execução feita sem OS">Feito</button>`,
          `<button class="cr-btn peq" data-editar="${i.id}">Editar</button>`);
        return `<tr>
          <td><b>${esc(i.placa)}</b><div class="sub">${esc(i.veiculo?.modelo || '')}${i.uso?.km != null ? ` · KM ${Number(i.uso.km).toLocaleString('pt-BR')}` : ''}</div></td>
          <td>${esc(i.servico)}${i.obs ? `<div class="sub">${esc(i.obs)}</div>` : ''}</td>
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
    if (!confirm(`Abrir OS preventiva para ${it.placa}: ${it.servico}?`)) return;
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

function _plCalendario() {
  const el = document.getElementById('plCorpo');
  const hoje = _pl.dados.hoje;
  const [ano, mes] = _pl.mes.split('-').map(Number);
  const primeiro = new Date(Date.UTC(ano, mes - 1, 1));
  const inicio = new Date(primeiro.getTime() - primeiro.getUTCDay() * 86400000);
  const lista = _plFiltrados();
  const atrasados = lista.filter((i) => i.situacao === 'vencido');
  const porDia = {};
  for (const i of lista) {
    if (!i.previsto) continue;
    const dia = i.previsto < hoje ? hoje : i.previsto; // vencidos aparecem hoje
    (porDia[dia] ||= []).push(i);
  }
  const nomeMes = primeiro.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const diasNoMes = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const celulas = Math.ceil((primeiro.getUTCDay() + diasNoMes) / 7) * 7;
  let html = '';
  for (let k = 0; k < celulas; k++) {
    const d = new Date(inicio.getTime() + k * 86400000);
    const iso = d.toISOString().slice(0, 10);
    const evs = porDia[iso] || [];
    html += `<div class="pl-dia ${d.getUTCMonth() !== mes - 1 ? 'fora' : ''} ${iso === hoje ? 'hoje' : ''}">
      <div class="d">${d.getUTCDate()}</div>
      ${evs.slice(0, 4).map((i) => `<span class="pl-ev ${i.situacao}" title="${esc(`${i.placa} · ${i.servico}`)}">${esc(i.placa)} · ${esc(i.servico)}</span>`).join('')}
      ${evs.length > 4 ? `<span class="sub">+${evs.length - 4}</span>` : ''}
    </div>`;
  }
  el.innerHTML = `
    ${atrasados.length ? `<div class="pl-atras"><b>${atrasados.length} vencida(s)</b> aparecem no dia de hoje.</div>` : ''}
    <div class="pl-calnav">
      <button class="cr-btn peq" id="plAnt">‹</button><b>${esc(nomeMes)}</b><button class="cr-btn peq" id="plProx">›</button>
      <button class="cr-btn peq" id="plHoje">Hoje</button>
      <span class="cr-ajuda">KM e horas viram data pela média de uso dos últimos 60 dias.</span>
    </div>
    <div class="pl-cal">${['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'].map((d) => `<div class="cab">${d}</div>`).join('')}${html}</div>`;
  const mover = (n) => {
    const d = new Date(Date.UTC(ano, mes - 1 + n, 1));
    _pl.mes = d.toISOString().slice(0, 7);
    _plCalendario();
  };
  document.getElementById('plAnt').addEventListener('click', () => mover(-1));
  document.getElementById('plProx').addEventListener('click', () => mover(1));
  document.getElementById('plHoje').addEventListener('click', () => { _pl.mes = hoje.slice(0, 7); _plCalendario(); });
}

// ---------------- Formulários ----------------

function _plForm(item = null) {
  const veics = (_os.opcoes?.veiculos) || [];
  const alvo = document.getElementById('manutSub');
  const v = item || { aviso_km: 1000, aviso_horas: 50, aviso_dias: 15 };
  const setores = [...new Set(veics.map((x) => x.setor).filter(Boolean))].sort();
  alvo.innerHTML = `
    <div class="os-topo"><button class="cr-btn peq" id="plVoltar">← Plano</button>
      <h3>${item ? `Editar: ${esc(item.placa)} · ${esc(item.servico)}` : 'Novo item do plano'}</h3></div>
    <form class="cr-form" id="plForm" novalidate style="max-width:820px">
      <p class="cr-intro">Informe pelo menos um intervalo. Vence o que chegar primeiro (KM, horas ou dias).
        A última execução é a base do cálculo; depois, cada OS preventiva concluída atualiza sozinha.</p>
      <div class="cr-grade">
        ${item ? '' : `
        <div class="cr-campo cheio">
          <label>Veículos <span class="obr">*</span> <span class="cr-ajuda" id="plQtd"></span></label>
          <div class="cr-filtros" style="margin:0 0 .3rem">
            <input id="plFiltroPlaca" placeholder="Filtrar placa ou modelo" style="min-height:34px;max-width:220px">
            <select id="plSetor" style="min-height:34px;max-width:200px"><option value="">Marcar por setor…</option>${setores.map((s) => `<option>${esc(s)}</option>`).join('')}</select>
            <button type="button" class="cr-btn peq" id="plLimpar">Desmarcar</button>
          </div>
          <div class="pl-placas" id="plPlacas">${veics.map((x) =>
            `<label data-txt="${esc(`${x.placa} ${x.modelo} ${x.setor}`.toLowerCase())}"><input type="checkbox" value="${esc(x.placa)}" data-setor="${esc(x.setor)}"> ${esc(x.placa)} <span class="sub">${esc(x.modelo)}</span></label>`).join('')}</div>
        </div>`}
        <div class="cr-campo cheio">
          <label for="plServ">Serviço <span class="obr">*</span></label>
          <input id="plServ" name="servico" list="plServs" maxlength="150" value="${esc(v.servico || '')}" placeholder="Ex.: Troca de óleo do motor e filtro">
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
      </div>
      <div id="plMsg"></div>
      <div class="cr-botoes">
        <button type="submit" class="cr-btn principal" id="plSalvar">${item ? 'Salvar' : 'Cadastrar no plano'}</button>
        ${item ? `<button type="button" class="cr-btn" id="plDesativar">${item.ativo === false ? 'Reativar' : 'Tirar do plano'}</button>` : ''}
      </div>
    </form>`;

  document.getElementById('plVoltar').addEventListener('click', () => _plDesenhar());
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
    if (!String(dados.servico || '').trim()) { msg.innerHTML = '<div class="cr-msg erro">Informe o serviço.</div>'; return; }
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
      <h3>Registrar execução: ${esc(item.placa)} · ${esc(item.servico)}</h3></div>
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
