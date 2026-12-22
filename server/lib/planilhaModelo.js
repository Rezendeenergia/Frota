// Importação dos serviços de um modelo de plano por planilha (aba
// "Modelos por tipo" do plano de manutenção).
//
// A planilha tem uma linha de cabeçalho e um serviço por linha. Colunas
// reconhecidas pelo nome (maiúsculas e acentos não importam):
//   Serviço      — obrigatória
//   Horas / KM / Dias — intervalo; pode preencher mais de um (vence o que chegar primeiro)
//   Intervalo    — alternativa às três acima: usa a medida do modelo (horas, KM ou dias)
//   Tipo         — preventiva (padrão), diária, quando necessário
//   Grupo        — ex.: "Cada 500 horas"
//   Só uma vez   — sim/x para serviço das primeiras horas (amaciamento)
// A leitura não grava nada: devolve os serviços para a tela mostrar e o
// gestor conferir antes de salvar o modelo.

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const COLUNAS = [
  ['servico', /^(servico|servicos|item|descricao|manutencao|atividade)/],
  ['horas', /^(horas?|h|horimetro|intervalo.*(hora|\bh\b))/],
  ['km', /^(km|quilometr|intervalo.*km)/],
  ['dias', /^(dias?|intervalo.*dia)/],
  ['intervalo', /^(intervalo|frequencia|periodicidade|a cada|cada)/],
  ['tipo', /^tipo/],
  ['grupo', /^(grupo|sistema|categoria|conjunto)/],
  ['unico', /(so uma vez|unico|uma vez)/],
];

/** Número de uma célula: 500, "500 h", "10.000 km", "1,5". null = vazio, NaN = inválido. */
export function numeroCelula(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  let t = String(v).toLowerCase().replace(/(horas?|hrs?|h|km|quil[oô]metros?|dias?|d)\b/g, '').replace(/\s+/g, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

/** Unidade escrita na célula ("500 h", "10.000 km", "180 dias"), se houver. */
function unidadeCelula(v) {
  const t = norm(v);
  if (/\bkm\b|quilometr/.test(t)) return 'km';
  if (/\bdias?\b/.test(t)) return 'dias';
  if (/\bh\b|\bhrs?\b|\bhoras?\b|\d\s*h$/.test(t)) return 'horas';
  return null;
}

function tipoCelula(v) {
  const t = norm(v);
  if (!t) return 'preventiva';
  if (/diari|10 ?h|dia a dia/.test(t)) return 'diaria';
  if (/necessari|condic|estado/.test(t)) return 'condicao';
  return 'preventiva';
}

const sim = (v) => /^(s|sim|x|1|true|verdadeiro|yes)$/.test(norm(v));

/**
 * Lê as linhas (matriz de células) e devolve { itens, avisos }.
 * `medida` = medida do modelo, usada na coluna genérica "Intervalo".
 */
export function lerLinhas(linhas, medida = 'horas') {
  const avisos = [];
  let diarias = 0;
  // Cabeçalho: primeira linha (até a 15ª) que tenha a coluna de serviço.
  let cab = -1; let mapa = {};
  for (let r = 0; r < Math.min(linhas.length, 15) && cab < 0; r++) {
    const m = {};
    (linhas[r] || []).forEach((cel, c) => {
      const h = norm(cel);
      if (!h) return;
      for (const [chave, re] of COLUNAS) if (m[chave] === undefined && re.test(h)) { m[chave] = c; break; }
    });
    if (m.servico !== undefined) { cab = r; mapa = m; }
  }
  if (cab < 0) return { itens: [], avisos: ['Não achei a coluna "Serviço" no cabeçalho da planilha.'] };
  if (mapa.horas === undefined && mapa.km === undefined && mapa.dias === undefined && mapa.intervalo === undefined) {
    avisos.push('Não achei coluna de intervalo (Horas, KM, Dias ou Intervalo). Os serviços vieram sem intervalo.');
  }
  const itens = []; const vistos = new Set();
  for (let r = cab + 1; r < linhas.length; r++) {
    const l = linhas[r] || [];
    const servico = String(l[mapa.servico] ?? '').replace(/\s+/g, ' ').trim().slice(0, 150);
    if (!servico) continue;
    const chave = norm(servico);
    if (vistos.has(chave)) { avisos.push(`Linha ${r + 1}: "${servico}" repetido, ficou o primeiro.`); continue; }
    vistos.add(chave);
    const it = { servico, grupo: null, tipo: 'preventiva', intervalo_horas: null, intervalo_km: null, intervalo_dias: null, unico: false };
    const pega = (col, campo) => {
      if (col === undefined) return;
      const n = numeroCelula(l[col]);
      if (n === null) return;
      if (Number.isNaN(n) || n <= 0) { avisos.push(`Linha ${r + 1} (${servico}): intervalo "${l[col]}" não é número.`); return; }
      it[campo] = campo === 'intervalo_horas' ? Math.round(n * 10) / 10 : Math.round(n);
    };
    pega(mapa.horas, 'intervalo_horas');
    pega(mapa.km, 'intervalo_km');
    pega(mapa.dias, 'intervalo_dias');
    if (mapa.intervalo !== undefined) {
      const unid = unidadeCelula(l[mapa.intervalo]) || medida;
      const campo = { horas: 'intervalo_horas', km: 'intervalo_km', dias: 'intervalo_dias' }[unid] || 'intervalo_horas';
      if (it[campo] === null) pega(mapa.intervalo, campo);
    }
    if (mapa.tipo !== undefined) it.tipo = tipoCelula(l[mapa.tipo]);
    if (mapa.grupo !== undefined) it.grupo = String(l[mapa.grupo] ?? '').trim().slice(0, 80) || null;
    if (mapa.unico !== undefined) it.unico = sim(l[mapa.unico]);
    // De 24 h para baixo (as de 10 h do fabricante) é checagem diária, não serviço do plano.
    const h = it.intervalo_horas || 0; const d = it.intervalo_dias || 0;
    if (it.tipo === 'preventiva' && !it.intervalo_km && ((h > 0 && h <= 24 && (!d || d <= 1)) || (!h && d === 1))) {
      it.tipo = 'diaria';
      diarias++;
    }
    if (it.tipo === 'preventiva' && !it.intervalo_horas && !it.intervalo_km && !it.intervalo_dias) {
      avisos.push(`Linha ${r + 1} (${servico}): sem intervalo; preencha na tela antes de salvar.`);
    }
    itens.push(it);
    if (itens.length >= 300) { avisos.push('Li só os primeiros 300 serviços.'); break; }
  }
  if (diarias) avisos.push(`${diarias} serviço(s) de 10 h (todo dia) marcados como Checagem diária: vão para o celular do operador, não para o plano.`);
  if (!itens.length) avisos.push('A planilha não tem serviços abaixo do cabeçalho.');
  return { itens, avisos };
}

/** Lê um .xlsx/.xls/.csv (bytes) e devolve { itens, avisos }. Usa a primeira aba com coluna "Serviço". */
export async function lerPlanilhaModelo(bytes, medida = 'horas') {
  const { read, utils } = await import('xlsx');
  let wb;
  const ehZipOuXls = bytes.length > 4 && ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf));
  try {
    if (ehZipOuXls) wb = read(bytes, { type: 'buffer', raw: false });
    else {
      // CSV: o Excel em português salva com ponto e vírgula.
      const txt = Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, '');
      const prim = txt.split(/\r?\n/)[0] || '';
      const FS = (prim.match(/;/g) || []).length > (prim.match(/,/g) || []).length ? ';' : ',';
      wb = read(txt, { type: 'string', FS, raw: false });
    }
  } catch { return { itens: [], avisos: ['Não consegui abrir o arquivo. Mande em .xlsx ou .csv.'] }; }
  let ultimo = null;
  for (const nome of wb.SheetNames) {
    const linhas = utils.sheet_to_json(wb.Sheets[nome], { header: 1, raw: true, defval: '' });
    const r = lerLinhas(linhas, medida);
    if (r.itens.length) return r;
    ultimo ||= r;
  }
  return ultimo || { itens: [], avisos: ['A planilha está vazia.'] };
}

/** Planilha modelo para baixar e preencher. */
export async function planilhaExemplo(medida = 'horas') {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Serviços');
  ws.columns = [
    { header: 'Serviço', key: 's', width: 55 },
    { header: 'Horas', key: 'h', width: 10 },
    { header: 'KM', key: 'k', width: 10 },
    { header: 'Dias', key: 'd', width: 8 },
    { header: 'Tipo', key: 't', width: 20 },
    { header: 'Grupo', key: 'g', width: 22 },
    { header: 'Só uma vez', key: 'u', width: 12 },
  ];
  const ex = medida === 'km'
    ? [['Óleo do motor e filtro - Trocar', '', 10000, 180, 'Preventiva', 'Cada 10.000 km', ''],
      ['Filtro de combustível - Trocar', '', 20000, '', 'Preventiva', 'Cada 20.000 km', ''],
      ['Pneus e calibragem - Verificar', '', '', '', 'Diária', '', '']]
    : [['Óleo do motor e filtro - Trocar', 250, '', '', 'Preventiva', 'Cada 250 horas', ''],
      ['Óleo do comando final - Trocar', 500, '', '', 'Preventiva', 'Primeiras 500 horas', 'Sim'],
      ['Filtro de ar primário - Limpar/Trocar', '', '', '', 'Quando necessário', '', ''],
      ['Nível de óleo do motor - Verificar', '', '', '', 'Diária', '', '']];
  ex.forEach((l) => ws.addRow(l));
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF7931E' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  const ins = wb.addWorksheet('Como preencher');
  ins.getColumn(1).width = 110;
  [
    'Um serviço por linha, na aba "Serviços". Apague os exemplos.',
    'Serviço: o que fazer (ex.: "Óleo do motor - Trocar").',
    'Horas (máquinas) ou KM (caminhões e carros): a cada quanto o serviço se repete. Dias é opcional (vence o que chegar primeiro).',
    'Tipo: Preventiva (entra no calendário), Diária (vai para a checagem diária do celular) ou Quando necessário (vai como item a verificar na OS). Vazio = Preventiva.',
    'Grupo: opcional, para organizar (ex.: "Cada 500 horas").',
    'Só uma vez: escreva Sim para serviço das primeiras horas (amaciamento), que sai do plano depois de feito.',
    'Depois de importar, a tela mostra os serviços para você conferir antes de salvar o modelo.',
  ].forEach((t) => ins.addRow([t]));
  return wb.xlsx.writeBuffer();
}
