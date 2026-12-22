// Regras de compra da OS, sem banco nem rota (fáceis de testar):
//   • quantas cotações cada faixa de valor exige antes da aprovação;
//   • rateio do valor da OS entre as obras.

/** Até R$ 200, 1 cotação; até R$ 500, 2; acima, 3. Vale enquanto ninguém mudar na tela. */
export const FAIXAS_PADRAO = [{ ate: 200, minimo: 1 }, { ate: 500, minimo: 2 }, { ate: null, minimo: 3 }];

/** Confere as faixas vindas da tela. Devolve { faixas } ou { erro }. */
export function validarFaixas(lista) {
  if (!Array.isArray(lista) || !lista.length || lista.length > 10) return { erro: 'Informe de 1 a 10 faixas.' };
  const faixas = [];
  for (let i = 0; i < lista.length; i++) {
    const ultima = i === lista.length - 1;
    const ate = ultima ? null : Number(lista[i]?.ate);
    const minimo = Number(lista[i]?.minimo);
    if (!Number.isInteger(minimo) || minimo < 1 || minimo > 10) return { erro: 'O mínimo de cotações vai de 1 a 10.' };
    const antes = faixas[i - 1];
    if (!ultima && !(ate > (antes?.ate ?? 0))) return { erro: 'Os valores das faixas precisam estar em ordem crescente.' };
    if (antes && minimo < antes.minimo) return { erro: 'Uma faixa de valor maior não pode pedir menos cotações que a anterior.' };
    faixas.push({ ate: ultima ? null : Math.round(ate * 100) / 100, minimo });
  }
  return { faixas };
}

/**
 * Situação das cotações da OS. Quem decide a faixa é a MAIOR cotação: se fosse
 * a menor, bastaria incluir uma cotação barata para aprovar uma cara. Duas
 * cotações do mesmo fornecedor contam como uma.
 */
export function situacaoCotacoes(cotacoes, faixas = FAIXAS_PADRAO) {
  const maior = cotacoes.reduce((m, c) => Math.max(m, Number(c.valor) || 0), 0);
  const minimo = faixas.find((f) => f.ate === null || maior <= f.ate).minimo;
  const fornecedores = new Set(cotacoes.map((c) => c.fornecedor_id ?? String(c.fornecedor).trim().toUpperCase())).size;
  return { maior, minimo, fornecedores, faltam: Math.max(0, minimo - fornecedores) };
}

/** Obras da OS: [{ numero, percentual }]. Sem percentual em nenhuma, divide por igual. Devolve { obras } ou { erro }. */
export function validarObras(lista) {
  const obras = [].concat(lista || [])
    .map((o) => ({ numero: String(o?.numero ?? '').trim(), percentual: o?.percentual }))
    .filter((o) => o.numero);
  if (obras.length > 20) return { erro: 'No máximo 20 obras por OS.' };
  if (obras.some((o) => !/^\d{6,12}$/.test(o.numero))) return { erro: 'Número de obra inválido: use só os dígitos.' };
  if (new Set(obras.map((o) => o.numero)).size !== obras.length) return { erro: 'A mesma obra aparece duas vezes.' };
  if (!obras.length) return { obras: [] };
  const vazio = (p) => p === null || p === undefined || p === '';
  if (obras.every((o) => vazio(o.percentual))) {
    const parte = Math.floor(10000 / obras.length);
    return { obras: obras.map((o, i) => ({ numero: o.numero, percentual: (i ? parte : 10000 - parte * (obras.length - 1)) / 100 })) };
  }
  const saida = obras.map((o) => ({ numero: o.numero, percentual: vazio(o.percentual) ? NaN : Math.round(Number(String(o.percentual).replace(',', '.')) * 100) / 100 }));
  if (saida.some((o) => !(o.percentual > 0 && o.percentual <= 100))) return { erro: 'Informe a parte (%) de cada obra.' };
  const soma = Math.round(saida.reduce((s, o) => s + o.percentual * 100, 0));
  if (soma !== 10000) return { erro: `As partes das obras somam ${String(soma / 100).replace('.', ',')}%; precisam somar 100%.` };
  return { obras: saida };
}

/** Divide o valor pelas obras em centavos exatos: a soma das partes é sempre o valor. */
export function ratear(valor, obras) {
  const total = Math.round((Number(valor) || 0) * 100);
  const partes = obras.map((o, i) => {
    const exato = (total * Math.round(o.percentual * 100)) / 10000;
    return { i, numero: o.numero, percentual: o.percentual, centavos: Math.floor(exato), resto: exato - Math.floor(exato) };
  });
  let sobra = total - partes.reduce((s, p) => s + p.centavos, 0);
  for (const p of [...partes].sort((a, b) => b.resto - a.resto || a.i - b.i)) {
    if (sobra <= 0) break;
    p.centavos += 1; sobra -= 1;
  }
  return partes.map((p) => ({ numero: p.numero, percentual: p.percentual, valor: p.centavos / 100 }));
}
