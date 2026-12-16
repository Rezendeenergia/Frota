# Frota — Painel TV e Rastreamento da Frota

Dois produtos num serviço só:
1. **Painel TV** (`/`): tela para TV em modo kiosk com indicadores de **manutenção da frota**, **abastecimento** e, no futuro, **estoque de combustível por localidade**. Atualiza a cada 30 min.
2. **Monitoramento / Rastreamento** (`/rastreamento`, embutido como aba "Monitoramento" dentro de `/frota` num `<iframe>`): importa as planilhas do rastreador e analisa **viagens fora do horário** e **motor ligado parado**, com histórico e evidências. Login único — mesma sessão da Central da Frota, sem login próprio.

- Produção: Render, serviço `painel-tv-rezende` (plano free, deploy automático na `main`).
- Sem banco próprio: o rastreamento usa tabelas `rast_*` no Supabase **Abast** (`horvznvaytzhwrmwjwxv`).
- O README.md tem o detalhe de cada parte (contratos de dados, variáveis, regras); mantenha-o atualizado junto com o código.

## Estrutura

- `server/index.js` — Express (ES modules): cache em memória reaquecido em segundo plano, `GET /api/painel` para a TV e as rotas do rastreamento; serve `public/`.
- `server/lib/`:
  - `sharepoint.js` — Graph com client credentials (mesmo app do CromFolgas, variáveis `SHAREPOINT_*`).
  - `manutencaoService.js` — lê e agrega `MANUTENÇÕES REZENDE ENERGIA.xlsx` do SharePoint (`MANUTENCAO_SHARE_URL`, `MANUTENCAO_SHEET`).
  - `abastecimentoService.js` — consome `GET /api/painel-tv` do Abast com `X-API-Key` (`ABASTECIMENTO_API_URL`, `ABASTECIMENTO_API_KEY`); o contrato da resposta está documentado aqui.
  - `estoqueService.js` — placeholder (card "Em breve").
  - `rastreamento.js` — API do rastreamento (login próprio, importação, consultas, evidências, usuários); todo acesso ao Supabase passa por aqui com a chave de serviço.
  - `formatters.js` — moeda e datas em pt-BR.
  - `comprasRua.js` — aba "Peças e serviços da rua": colaborador de campo lança compra feita fora (placa, KM, fornecedor, valor, pagamento, foto da nota) e o setor de frota confere. Tabela `frota_compras_rua` e bucket privado `frota-notas` no Abast (`database/003_frota_compras_rua.sql`). Rotas `/api/frota/compras-rua*`, registradas antes do `express.json()` geral por causa do tamanho da foto. Tela em `public/compras-rua.js` (sub-aba "Compras da rua" da Manutenção); link direto `/frota?aba=compras`.
  - `frotaComum.js` — funções comuns dos lançamentos (Supabase Abast com chave de serviço, anexos no bucket `frota-notas`, validação, datas de Santarém, e-mail pelo Graph).
  - `manutencaoOs.js` — ordens de serviço da aba Manutenção, em etapas: cotação → pedido de pagamento → execução → concluída (ou cancelada), com linha do tempo. Alçada: acima de `FROTA_LIMITE_APROVACAO` só a Presidência aprova. Tabelas `frota_os*` (`database/004_frota_os.sql`). Rotas `/api/frota/os*`. Tela em `public/manutencao-os.js`, que também monta as sub-abas da Manutenção (Painel, Ordens de serviço, Compras da rua, Plano).
  - `planoManutencao.js` — plano de manutenção (sub-aba "Plano de manutenção"): preventivas por veículo por KM, horas ou dias; KM/horímetro atual = maior valor informado no abastecimento (`requests`); KM/horas viram data prevista pela média dos últimos 60 dias. "Gerar OS" abre OS preventiva ligada ao item (`frota_os.plano_item_id`) e a conclusão dela renova o item. Alerta diário `POST /api/frota/plano/alerta` com `X-Cron-Token` (GitHub Actions `.github/workflows/alerta-plano.yml`). Tabela `frota_plano_itens` (`database/005_frota_plano.sql`). Tela em `public/plano-manutencao.js`.
  - Todo e-mail enviado por `frotaComum.enviarEmail` fica em `frota_emails_log` (para o card de e-mails dos Indicadores).
  - `indicadoresGestao.js` — área "Gestão da manutenção" da aba Indicadores (`GET /api/frota/indicadores/gestao`): plano (vencidos/chegando), OS em cotação, OS para aprovar (status `cotacao` com "Pediu aprovação" no histórico, menor cotação e alçada), OS aprovadas sem pedido de pagamento, compras da rua a conferir e e-mails dos últimos 30 dias (`frota_emails_log`). Cada bloco falha sozinho. Tela em `public/indicadores-gestao.js`.
  - `locacaoCustosFixos.js` — aba "Locação": contratos de veículos e embarcações lidos do Supabase **Custos Fixos** (`cuksaultanoskhctxsox`) pela função `frota.locacoes()` com o usuário só-leitura `frota_leitura` (`database/006_custosfixos_frota_leitura.sql`, roda no Custos Fixos), via `CUSTOSFIXOS_DB_URL` (pacote `pg`); junta com `vehicles` do Abast pela placa e mostra conferência entre os sistemas. Sem a variável, cai na planilha `VEICULOS_SHARE_URL`. Se mudar a tabela `alugueis` no Custos Fixos, ajuste a função.
  - `medicao.js` — aba "Medição do posto": lê o borderô em PDF e compara com as requisições (`requests`) do Abast; só leitura; o .xlsx (exceljs) tem aba Resumo no modelo do e-mail e Conferência com o destino das transferências das bombonas. Rotas em `frota.js` (`/api/frota/medicao/*`); tela em `public/medicao.js`.
- `public/` — `index.html` + `app.js` (TV, tema escuro); `rastreamento.html` + `rastreamento.js`; regras do rastreamento em `fora-horario-core.js` e `ociosidade-core.js`; `xlsx-mini.js` lê a planilha no navegador.
- `server/test-run.mjs` — roda a agregação de manutenção sobre `server/test-fixture.xlsx` (`node server/test-run.mjs`). Rode depois de mexer na leitura da planilha de manutenção.
- Rodar local: `npm install && npm run dev`.

## Regras do rastreamento

- Expediente: segunda a sexta 08h–19h, sábado 08h–12h; domingo e feriado o dia todo é fora de horário. Viagem que encosta no horário proibido conta inteira; viagens de até 1 km são ignoradas. Feriados municipais e pontos facultativos são cadastrados na tela.
- Motor ligado parado: trechos com mais de 5 min; litros = horas × L/h (editável) e R$ = litros × preço médio pago no período (`fuel_records` do Abast).
- Sem duplicidade: arquivo repetido é recusado (hash SHA-256) e cada viagem/trecho é identificado por veículo + início + fim. Todas as viagens são guardadas, então mudar uma regra vale também para o histórico.
- Tabelas `rast_usuarios`, `rast_importacoes`, `rast_viagens`, `rast_ociosidade`, `rast_config`, funções `rast_importar` e `rast_precos`, bucket privado `rast-evidencias`. RLS ligado sem políticas: só o servidor acessa; o navegador nunca recebe chave do Supabase.
- Login único com a Central da Frota: mesmo cookie de sessão (`frota_sess`, criado em `/frota/login` por `server/lib/frota.js`) é lido também por `server/lib/rastreamento.js` — `FROTA_SESSION_SECRET`/`RAST_SESSION_SECRET` precisam ser o mesmo valor nas duas rotas. No 1º acesso de cada pessoa ela é criada em `rast_usuarios` como `operador`/`ativo`; `admin` e `ativo` são geridos na própria aba "Usuários", não existe mais login/senha separados do Rastreamento.

## Variáveis (Render)

`SHAREPOINT_CLIENT_ID/SECRET/TENANT_ID`, `MANUTENCAO_SHARE_URL`, `MANUTENCAO_SHEET`, `ABASTECIMENTO_API_URL`, `ABASTECIMENTO_API_KEY`, `RAST_SUPABASE_URL` (opcional), `RAST_SUPABASE_SERVICE_KEY`, `FROTA_SESSION_SECRET` (ou `RAST_SESSION_SECRET` — tem que ser o mesmo valor usado pela Central da Frota). Opcionais das OS: `FROTA_GESTORES` (quem abre e movimenta OS; vazio = todos), `FROTA_APROVADORES`, `FROTA_LIMITE_APROVACAO` (R$) e `FROTA_APROVADORES_PRESIDENCIA` (acima do limite só eles aprovam), `FROTA_EMAIL_FINANCEIRO` (grupo do financeiro, recebe o pedido de pagamento). Plano: `FROTA_EMAIL_PLANO` (quem recebe o alerta diário), `FROTA_CRON_TOKEN` (mesmo valor no segredo do GitHub Actions), `FROTA_URL_PUBLICA` (opcional, link dos e-mails). Locação: `CUSTOSFIXOS_DB_URL` (conexão do usuário `frota_leitura` no pooler do Custos Fixos; sem ela usa a planilha). Opcionais da aba Peças e serviços da rua: `FROTA_CONFERENTES` (e-mails que conferem; vazio = qualquer pessoa logada), `FROTA_EMAIL_REMETENTE` e `FROTA_EMAIL_AVISO` (aviso por e-mail a cada compra; o app do Azure precisa de Mail.Send). Sem as `RAST_*`/`FROTA_SESSION_SECRET`, a TV funciona e só a aba Monitoramento/`/rastreamento` mostra "não configurado".

## Cuidados

- A TV fica ligada o dia todo: erros de uma fonte devem aparecer só no card dela, sem derrubar a tela inteira.
- Mudança de esquema nas tabelas `rast_*` afeta o projeto Abast: use SQL idempotente e avise o dono antes.

## Ecossistema Rezende (vale para todos os sistemas)

- **Portal Rezende** (repo `Rezendeenergia/PortalRez`, https://portalrez.onrender.com) é a porta de entrada e o centro dos acessos: setores, pessoas e nível (visualizar / editar / administrar) ficam na tela **Acessos** do portal. Sistema novo deve perguntar ao portal quem pode entrar, em vez de manter lista própria de usuários.
- **Indicadores no portal:** o portal lê os totais de cada sistema chamando a função `portal.kpis()` no banco Supabase do sistema, com o usuário `portal_leitura` (só executa essa função). O SQL fica em `PortalRez/database/kpis/<chave>.sql`. Ao renomear ou mudar tabelas/colunas usadas ali, ajuste esse arquivo e a função no banco, senão a caixa do setor no portal quebra. Não apague o schema `portal` nem o papel `portal_leitura`.
- **Login:** somente conta Microsoft corporativa `@rezendeenergia.com.br`, tenant `56a8eefc-c653-4efd-a3db-db881ffbde6e`. O app do Azure usado para ler o SharePoint é o mesmo dos outros sistemas (variáveis `SHAREPOINT_CLIENT_ID/SECRET/TENANT_ID`).
- **Visual:** padrão Rezende (`rezende-tema.css` / `rezende-tema.js`, modo claro e escuro, laranja da marca, fontes Barlow). Telas novas seguem esse tema.
- **Idioma:** telas, mensagens, comentários e commits em português do Brasil, em linguagem simples (quem usa não é desenvolvedor). Datas no fuso de Santarém-PA (`America/Santarem`, UTC−3).
- **Deploy:** Render, com deploy automático a cada push na `main`. Banco: Supabase (região São Paulo).
- **Fluxo de trabalho:** mudanças vão por branch + pull request para a `main` (o dono revisa e faz o merge); só o PortalRez pode receber commit direto na `main`. Mudança de banco vai em arquivo `.sql` versionado no repo e é aplicada pelo dono no SQL Editor do Supabase; não rode SQL de alteração em produção sem ele pedir.
- **Segredos:** nunca escreva senha, chave ou token no código nem em commit; tudo vem de variável de ambiente no Render. Dados pessoais (CPF, salário, telefone) não vão para logs, prints ou planilhas exportadas sem necessidade.
