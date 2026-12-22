// Filas por cargo: as telas "Aprovações" e "Pagamentos" do menu.
//
//   Aprovações → OS em que o comprador já pediu aprovação, com todas as cotações;
//                e, à parte, as que ainda estão sendo cotadas.
//   Pagamentos → OS aprovadas esperando o financeiro.
//
// Rota: GET /api/frota/filas. Cada pessoa só recebe as filas das telas dela
// (telasDe, em manutencaoOs.js). Aprovar e pagar continuam nas rotas das OS,
// que conferem o cargo e o limite de novo. Tela em public/filas-os.js.

import { lerOsAbertas, montarOs } from './indicadoresGestao.js';
import { lerFaixas, lerFornecedores } from './cadastros.js';
import { limiteAprovacao, pendenciasAprovacao, podeAprovar, podePagar, telasDe } from './manutencaoOs.js';

export function registrarFilas(r, autenticar) {
  r.get('/filas', autenticar, async (req, res) => {
    const email = req.usuario.email;
    const telas = telasDe(email);
    res.set('Cache-Control', 'no-store');
    if (!telas.aprovacoes && !telas.pagamentos) return res.json({ telas });
    try {
      const { abertas, cotacoes, historico } = await lerOsAbertas();
      const os = montarOs(abertas, cotacoes, historico, { limite: limiteAprovacao(), email });
      const saida = { telas };
      if (telas.aprovacoes) {
        const faixas = await lerFaixas();
        const comCotacoes = (o) => ({
          ...o,
          // Ex.: tiraram uma cotação depois do pedido. O servidor recusa a aprovação; a tela explica.
          pendencias: pendenciasAprovacao({ obras: o.obras, sem_obra: o.semObra }, cotacoes.filter((c) => c.os_id === o.id), faixas),
          cotacoes: cotacoes.filter((c) => c.os_id === o.id)
            .sort((a, b) => Number(a.valor) - Number(b.valor))
            .map((c) => ({
              id: c.id, fornecedor: c.fornecedor, valor: Number(c.valor), prazoDias: c.prazo_dias, obs: c.obs, itens: c.itens || [],
              temAnexo: !!c.anexo_tipo, possoAprovar: podeAprovar(email, Number(c.valor)),
            })),
        });
        saida.aprovacoes = {
          possoAprovar: podeAprovar(email),
          esperando: os.paraAprovar.map(comCotacoes),
          emCotacao: os.emCotacao,
        };
      }
      if (telas.pagamentos) {
        const forn = await lerFornecedores(os.aguardandoPagamento.map((o) => o.fornecedorId));
        saida.pagamentos = {
          possoPagar: podePagar(email),
          esperando: os.aguardandoPagamento.map((o) => ({ ...o, dadosFornecedor: forn.get(o.fornecedorId) || null })),
        };
      }
      res.json(saida);
    } catch (err) {
      console.error('[filas]', err?.message || err);
      res.status(502).json({ erro: 'Não foi possível carregar as ordens de serviço agora. Tente de novo em instantes.' });
    }
  });
}
