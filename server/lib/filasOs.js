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
import { limiteAprovacao, podeAprovar, podePagar, telasDe } from './manutencaoOs.js';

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
        const comCotacoes = (o) => ({
          ...o,
          cotacoes: cotacoes.filter((c) => c.os_id === o.id)
            .sort((a, b) => Number(a.valor) - Number(b.valor))
            .map((c) => ({
              id: c.id, fornecedor: c.fornecedor, valor: Number(c.valor), prazoDias: c.prazo_dias, obs: c.obs,
              temAnexo: !!c.anexo_tipo, possoAprovar: podeAprovar(email, Number(c.valor)),
            })),
        });
        saida.aprovacoes = {
          possoAprovar: podeAprovar(email),
          esperando: os.paraAprovar.map(comCotacoes),
          emCotacao: os.emCotacao,
        };
      }
      if (telas.pagamentos) saida.pagamentos = { possoPagar: podePagar(email), esperando: os.aguardandoPagamento };
      res.json(saida);
    } catch (err) {
      console.error('[filas]', err?.message || err);
      res.status(502).json({ erro: 'Não foi possível carregar as ordens de serviço agora. Tente de novo em instantes.' });
    }
  });
}
