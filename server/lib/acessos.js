// Quem pode fazer o quê na Central, por cargo, definido no Portal Rezende
// (tela Acessos › Central da Frota):
//   solicitante → setor de frota: abre e movimenta a OS, plano, veículos, conferência das compras
//   cotacao     → compradores: cotações e pedido de aprovação
//   aprovacao   → aprova a cotação, até o limite da pessoa (null = qualquer valor)
//   pagamento   → financeiro: pagamento da OS aprovada
//
// Variáveis (Render):
//   INTEGRACAO_TOKEN — o mesmo valor do serviço PortalRez. Sem ela, valem as regras antigas (FROTA_*).
//   PORTAL_URL       — opcional (padrão https://portalrez.onrender.com)
//
// Com a variável definida, o portal manda:
//   controle desligado no portal → regras antigas (FROTA_*)
//   controle ligado              → só o cargo vale; as variáveis FROTA_* de permissão são ignoradas
//   portal nunca respondeu       → ninguém altera nada (503) até ele responder; consultar continua livre
// A última resposta boa vale por 12 h se o portal cair.

import { permitido } from './frotaComum.js';

const VALIDADE_MS = 60 * 1000;
const COPIA_MAX_MS = 12 * 3600 * 1000;
const ESPERA_ERRO_MS = 10 * 1000;

let copia = null;      // { em, ativo, pessoas: Map(email → { nome, cargos:Set, limite, acessoCompleto }) }
let ultimaFalha = 0;
let emAndamento = null;

const token = () => process.env.INTEGRACAO_TOKEN || '';
const portal = () => (process.env.PORTAL_URL || 'https://portalrez.onrender.com').replace(/\/$/, '');
const minusculo = (e) => String(e || '').trim().toLowerCase();

async function consultar() {
  const res = await fetch(`${portal()}/api/integracao/frota`, {
    headers: { Authorization: `Bearer ${token()}` },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`portal respondeu ${res.status}${res.status === 401 ? ' (INTEGRACAO_TOKEN diferente do portal)' : ''}`);
  const d = await res.json();
  if (typeof d?.ativo !== 'boolean' || !Array.isArray(d.pessoas)) throw new Error('resposta inesperada do portal');
  const pessoas = new Map(d.pessoas.map((p) => {
    // Limite que não é número nem null não vira "qualquer valor": trata como zero.
    const limite = p.limite_aprovacao === null ? null : Number(p.limite_aprovacao) || 0;
    return [minusculo(p.email), { nome: p.nome, cargos: new Set(p.cargos), limite, acessoCompleto: p.acesso_completo === true }];
  }));
  copia = { em: Date.now(), ativo: d.ativo, pessoas };
}

/** Mantém a cópia dos acessos em dia. Nunca lança erro. Chamada a cada requisição com login. */
export async function atualizarAcessos() {
  if (!token()) return;
  const agora = Date.now();
  if (copia && agora - copia.em < VALIDADE_MS) return;
  if (agora - ultimaFalha < ESPERA_ERRO_MS) return;
  emAndamento ||= consultar()
    .then(() => { ultimaFalha = 0; })
    .catch((e) => { ultimaFalha = Date.now(); console.error('[acessos] consulta ao portal:', e?.message || e); })
    .finally(() => { emAndamento = null; });
  await emAndamento;
}

/** 'variaveis' (regras antigas), 'portal' (por cargo) ou 'indisponivel' (não dá para saber). */
export function modoAcessos() {
  if (!token()) return 'variaveis';
  if (!copia || Date.now() - copia.em > COPIA_MAX_MS) return 'indisponivel';
  return copia.ativo ? 'portal' : 'variaveis';
}

/** Tem o cargo? No modo antigo, vale a lista da variável (vazia = todos podem). */
export function temCargo(cargo, variavel, email) {
  const modo = modoAcessos();
  if (modo === 'variaveis') return permitido(variavel, email);
  return modo === 'portal' && !!copia.pessoas.get(minusculo(email))?.cargos.has(cargo);
}

export const ehSolicitante = (email) => temCargo('solicitante', 'FROTA_GESTORES', email);

/** Só no modo portal: { limite } de quem aprova (null = qualquer valor) ou null se não aprova. */
export function aprovador(email) {
  const p = modoAcessos() === 'portal' ? copia.pessoas.get(minusculo(email)) : null;
  return p?.cargos.has('aprovacao') ? { limite: p.limite } : null;
}

/** Só no modo portal: e-mails de quem tem o cargo. */
export function pessoasComCargo(cargo) {
  if (modoAcessos() !== 'portal') return [];
  return [...copia.pessoas].filter(([, p]) => p.cargos.has(cargo)).map(([email, p]) => ({ email, limite: p.limite }));
}

/** Cargos da pessoa para mostrar na tela (null = modo antigo). */
export function cargosDe(email) {
  if (modoAcessos() !== 'portal') return null;
  return [...(copia.pessoas.get(minusculo(email))?.cargos || [])];
}

/** Super admin do portal: vê todas as telas da Central. Não dá direito de aprovar nem de pagar (isso é do cargo). */
export function acessoCompleto(email) {
  return modoAcessos() !== 'indisponivel' && !!copia?.pessoas.get(minusculo(email))?.acessoCompleto;
}

/** Resposta para quem não pode: distingue "sem cargo" de "portal fora do ar". */
export function recusar(res, mensagem) {
  if (modoAcessos() === 'indisponivel')
    return res.status(503).json({ erro: 'Não consegui confirmar os acessos no Portal Rezende. Tente de novo em instantes.' });
  return res.status(403).json({ erro: mensagem });
}

/** Middleware: deixa passar só quem atende à regra. */
export const exigir = (regra, mensagem) => (req, res, next) =>
  (regra(req.usuario.email) ? next() : recusar(res, mensagem));

/** Só para os testes. */
export function _limparAcessos() { copia = null; ultimaFalha = 0; emAndamento = null; }
