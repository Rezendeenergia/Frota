// Aba Indicadores — área "Gestão da manutenção": um resumo do que precisa de
// atenção hoje, montado a partir das tabelas da Central no Abast.
//
//   • Plano de manutenção: itens vencidos e próximos (planoManutencao.js).
//   • OS em cotação: status "cotacao" sem pedido de aprovação ainda.
//   • OS para aprovar: status "cotacao" em que alguém clicou "Pedir aprovação"
//     (linha "Pediu aprovação" no histórico), com a menor cotação e a alçada.
//   • OS aprovadas esperando o financeiro pagar (status "pagamento").
//   • Uso dos veículos: quantos estão em uso e os não devolvidos ainda sem conferência.
//   • Compras da rua a conferir e e-mails enviados nos últimos 30 dias.
//
// Rota: GET /api/frota/indicadores/gestao (login da Central). Cada bloco
// falha sozinho: se um não carregar, os outros aparecem com um aviso.

import { sb, sbTodos, hojeSantarem } from './frotaComum.js';
import { carregarPlano } from './planoManutencao.js';
import { resumoUsos } from './usoVeiculos.js';
import { limiteAprovacao, podeAprovar } from './manutencaoOs.js';

const DIAS_EMAILS = 30;

function diasDesde(iso, hoje) {
  if (!iso) return null;
  return Math.max(0, Math.round((Date.parse(`${hoje}T12:00:00Z`) - Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`)) / 86400000));
}

/** Separa as OS em cotação entre "ainda cotando" e "esperando aprovação". */
export function montarOs(osAbertas, cotacoes, historico, { limite = null, email = '', hoje = hojeSantarem() } = {}) {
  const cotPorOs = new Map();
  for (const c of cotacoes) {
    if (!cotPorOs.has(c.os_id)) cotPorOs.set(c.os_id, []);
    cotPorOs.get(c.os_id).push(c);
  }
  const pedidoEm = new Map();
  for (const h of historico) {
    if (h.acao !== 'Pediu aprovação') continue;
    const atual = pedidoEm.get(h.os_id);
    if (!atual || h.em > atual) pedidoEm.set(h.os_id, h.em);
  }

  const emCotacao = [];
  const paraAprovar = [];
  const aguardandoPagamento = [];
  for (const os of osAbertas) {
    const base = {
      id: os.id, numero: os.numero, pedido: os.pedido_numero, obras: os.obras, semObra: os.sem_obra, centroCusto: os.centro_custo, placa: os.placa, tipo: os.tipo, descricao: os.descricao,
      oficina: os.oficina, dataEntrada: os.data_entrada, diasAberta: diasDesde(os.data_entrada, hoje),
    };
    if (os.status === 'pagamento') {
      aguardandoPagamento.push({ ...base, fornecedor: os.fornecedor, fornecedorId: os.fornecedor_id, valor: Number(os.valor_aprovado) || 0,
        formaPagamento: os.forma_pagamento, vencimento: os.vencimento, aprovadoEm: os.aprovado_em, aprovadoPor: os.aprovado_por });
      continue;
    }
    if (os.status !== 'cotacao') continue;
    const cots = (cotPorOs.get(os.id) || []).slice().sort((a, b) => Number(a.valor) - Number(b.valor));
    const menor = cots.length ? Number(cots[0].valor) : null;
    const item = {
      ...base,
      qtdCotacoes: cots.length,
      menorValor: menor,
      menorFornecedor: cots[0]?.fornecedor || null,
    };
    const pedido = pedidoEm.get(os.id);
    if (pedido && cots.length) {
      const presidencia = limite !== null && menor !== null && menor > limite;
      paraAprovar.push({
        ...item,
        pedidoEm: pedido,
        diasEsperando: diasDesde(pedido, hoje),
        presidencia,
        euPossoAprovar: !!email && podeAprovar(email, menor),
      });
    } else {
      emCotacao.push(item);
    }
  }
  const porAntiguidade = (a, b) => (b.diasAberta ?? 0) - (a.diasAberta ?? 0);
  return {
    emCotacao: emCotacao.sort(porAntiguidade),
    paraAprovar: paraAprovar.sort((a, b) => (b.diasEsperando ?? 0) - (a.diasEsperando ?? 0)),
    aguardandoPagamento: aguardandoPagamento.sort(porAntiguidade),
    valorParaAprovar: paraAprovar.reduce((s, o) => s + (o.menorValor || 0), 0),
    limiteAprovacao: limite,
  };
}

/** OS em cotação ou esperando pagamento, com as cotações e os pedidos de aprovação delas. */
export async function lerOsAbertas() {
  const abertas = await sb('/rest/v1/frota_os?select=id,numero,pedido_numero,obras,sem_obra,centro_custo,placa,tipo,descricao,oficina,data_entrada,status,fornecedor_id,fornecedor,valor_aprovado,forma_pagamento,vencimento,aprovado_em,aprovado_por&status=in.(cotacao,pagamento)&order=data_entrada.asc,id.asc&limit=1000') || [];
  const ids = abertas.filter((o) => o.status === 'cotacao').map((o) => o.id);
  const [cotacoes, historico] = ids.length
    ? await Promise.all([
      sbTodos(`/rest/v1/frota_os_cotacoes?select=id,os_id,fornecedor_id,fornecedor,valor,prazo_dias,obs,itens,anexo_tipo&os_id=in.(${ids.join(',')})&order=os_id.asc,id.asc`),
      sbTodos(`/rest/v1/frota_os_historico?select=os_id,acao,em&os_id=in.(${ids.join(',')})&acao=eq.${encodeURIComponent('Pediu aprovação')}&order=os_id.asc,id.asc`),
    ])
    : [[], []];
  return { abertas, cotacoes, historico };
}

/** Resumo do plano: contagens e a lista do que está vencido ou perto. */
export function montarPlano(itens) {
  const conta = (s) => itens.filter((i) => i.situacao === s).length;
  const ordem = { vencido: 0, proximo: 1 };
  const atencao = itens
    .filter((i) => i.situacao === 'vencido' || i.situacao === 'proximo')
    .sort((a, b) => (ordem[a.situacao] - ordem[b.situacao]) || String(a.previsto || '').localeCompare(String(b.previsto || '')))
    .map((i) => ({
      id: i.id, placa: i.placa, servico: i.servico, situacao: i.situacao, previsto: i.previsto,
      modelo: i.veiculo?.modelo || '', osAberta: !!i.os_aberta_id,
    }));
  return {
    total: itens.length,
    vencidos: conta('vencido'),
    proximos: conta('proximo'),
    emDia: conta('em_dia'),
    semBase: conta('sem_base'),
    comOsAberta: itens.filter((i) => i.os_aberta_id).length,
    veiculos: new Set(itens.map((i) => i.placa)).size,
    atencao,
  };
}

export function montarEmails(linhas) {
  const porTipo = {};
  for (const l of linhas) porTipo[l.tipo || 'outro'] = (porTipo[l.tipo || 'outro'] || 0) + 1;
  return {
    dias: DIAS_EMAILS,
    total: linhas.length,
    falhas: linhas.filter((l) => l.ok === false).length,
    porTipo: Object.entries(porTipo).sort((a, b) => b[1] - a[1]).map(([tipo, qtd]) => ({ tipo, qtd })),
    ultimo: linhas[0]?.enviado_em || null,
  };
}

async function bloco(nome, fn) {
  try { return await fn(); }
  catch (err) {
    console.error(`[indicadores] ${nome}:`, err?.message || err);
    return { erro: `Não foi possível carregar ${nome} agora.` };
  }
}

export function registrarIndicadoresGestao(r, autenticar) {
  r.get('/indicadores/gestao', autenticar, async (req, res) => {
    const hoje = hojeSantarem();
    const email = req.usuario?.email || '';
    const desde = new Date(Date.now() - DIAS_EMAILS * 86400000).toISOString();

    const [plano, os, compras, emails, usos] = await Promise.all([
      bloco('o plano de manutenção', async () => montarPlano((await carregarPlano()).itens)),
      bloco('as ordens de serviço', async () => {
        const { abertas, cotacoes, historico } = await lerOsAbertas();
        return montarOs(abertas, cotacoes, historico, { limite: limiteAprovacao(), email, hoje });
      }),
      bloco('as compras da rua', async () => {
        const linhas = await sbTodos('/rest/v1/frota_compras_rua?select=id,valor,data_compra&status=eq.a_conferir&order=data_compra.asc,id.asc');
        return {
          aConferir: linhas.length,
          valor: linhas.reduce((s, l) => s + (Number(l.valor) || 0), 0),
          maisAntiga: linhas[0]?.data_compra || null,
        };
      }),
      bloco('os e-mails enviados', async () => montarEmails(
        await sbTodos(`/rest/v1/frota_emails_log?select=enviado_em,tipo,ok&enviado_em=gte.${encodeURIComponent(desde)}&order=enviado_em.desc,id.desc`),
      )),
      bloco('o uso dos veículos', resumoUsos),
    ]);

    res.set('Cache-Control', 'no-store');
    res.json({ hoje, plano, os, compras, emails, usos });
  });
}
