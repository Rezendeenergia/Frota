// Lê a planilha de obras (o "Planejador de Obras" da operação ou qualquer
// lista com as mesmas colunas). Colunas reconhecidas pelo nome:
//   Nota (ou Obra / Número da obra) — obrigatória, só dígitos
//   Descrição da obra, Município (ou Localidade), Tipo de obra, Situação obra

import { read, utils } from 'xlsx';

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const COLUNAS = [
  ['numero', /^(nota|obra|numero|n[ºo°]\.?|numero da obra|n[ºo°]\.? da obra)$/],
  ['descricao', /^descricao/],
  ['municipio', /^(municipio|localidade|cidade)/],
  ['tipo', /^tipo/],
  ['situacao', /^(situacao|status)( da)?( obra)?$/],
];

/** Obra concluída ou cancelada não aparece na abertura da OS. */
export const obraEncerrada = (situacao) => /conclu|cancel/.test(norm(situacao));

export function lerLinhasObras(linhas) {
  let mapa = null; let cab = -1;
  for (let r = 0; r < Math.min(linhas.length, 30) && !mapa; r++) {
    const m = {};
    (linhas[r] || []).forEach((cel, c) => {
      const h = norm(cel);
      for (const [k, re] of COLUNAS) if (m[k] === undefined && re.test(h)) { m[k] = c; break; }
    });
    if (m.numero !== undefined && Object.keys(m).length > 1) { mapa = m; cab = r; }
  }
  if (!mapa) return [];
  const obras = new Map();
  for (const l of linhas.slice(cab + 1)) {
    const numero = String(l?.[mapa.numero] ?? '').trim();
    if (!/^\d{6,12}$/.test(numero)) continue;
    const pega = (k, max) => (mapa[k] === undefined ? null : String(l[mapa[k]] ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null);
    obras.set(numero, { numero, descricao: pega('descricao', 200), municipio: pega('municipio', 80), tipo: pega('tipo', 60), situacao: pega('situacao', 60) });
  }
  return [...obras.values()];
}

/** Devolve as obras da primeira aba que tiver a coluna do número. */
export function lerPlanilhaObras(bytes) {
  let wb;
  try { wb = read(bytes, { type: 'buffer' }); } catch { return []; }
  for (const nome of wb.SheetNames) {
    const obras = lerLinhasObras(utils.sheet_to_json(wb.Sheets[nome], { header: 1, raw: true, defval: '' }));
    if (obras.length) return obras;
  }
  return [];
}
