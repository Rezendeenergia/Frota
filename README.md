# Painel TV — Rezende Energia

Tela para TV (modo kiosk) com indicadores de **manutenção da frota**, **abastecimento** e, futuramente, **estoque de combustível por localidade**. Atualiza os dados a cada 30 minutos.

Segue a mesma arquitetura do CromFolgas: um serviço Node/Express que busca os dados em segundo plano, guarda em cache, e serve uma página estática que a TV mantém aberta o dia todo.

## Estrutura

```
painel-tv/
├── server/
│   ├── index.js                 # Express: cache, /api/painel, serve o front
│   └── lib/
│       ├── sharepoint.js        # Auth Microsoft Graph (mesmo padrão do CromFolgas)
│       ├── formatters.js        # Parsing de moeda/data em pt-BR
│       ├── manutencaoService.js # Lê e agrega a planilha de manutenção
│       ├── abastecimentoService.js # Consome o endpoint /api/painel-tv do sistema de abastecimento
│       └── estoqueService.js    # Placeholder (estoque por localidade — futuro)
├── public/
│   ├── index.html               # Tela da TV (dark, 3 colunas)
│   └── app.js                   # Busca /api/painel e renderiza
├── package.json
└── render.yaml
```

## Como os dados chegam na tela

1. **Manutenção**: lê `MANUTENÇÕES REZENDE ENERGIA.xlsx` direto do SharePoint via Microsoft Graph (client-credentials — sem login interativo), mesma credencial de app já usada pelo CromFolgas.
2. **Abastecimento**: consome um endpoint que **você** (TI) vai expor no app de abastecimento (`abast-56aa.onrender.com`), protegido por API key. O contrato exato está documentado em `server/lib/abastecimentoService.js` — resumo abaixo.
3. **Estoque por localidade**: ainda não existe fonte. O card já aparece na tela como "Em breve" e não precisa de nenhuma mudança de código quando a fonte existir — só trocar o corpo de `fetchEstoque()`.

Se qualquer uma das três fontes falhar, as outras duas continuam aparecendo normalmente (cada uma degrada de forma independente).

## Contrato do endpoint de abastecimento

Implemente no app de abastecimento:

```
GET /api/painel-tv
Header: X-API-Key: <mesma chave que você vai colocar em ABASTECIMENTO_API_KEY>

200 OK:
{
  "geradoEm": "2026-09-08T12:00:00.000Z",
  "periodo": "últimos 7 dias",
  "totalLitros": 4230.5,
  "custoTotal": 25120.30,
  "qtdAbastecimentos": 58,
  "pendentesAprovacao": 3,
  "porPosto":   [ { "chave": "Posto Central", "litros": 1800, "custo": 10800 } ],
  "porVeiculo": [ { "chave": "QCP2G44 · Ranger", "litros": 320, "custo": 1920 } ],
  "bombonas":   [ { "nome": "Bombona Norte", "litrosRestantes": 1200, "capacidade": 5000 } ]
}
```

Qualquer campo que ainda não exista pode vir `null`/`0`/`[]` — a tela já lida com isso sem quebrar o layout. Enquanto esse endpoint não estiver pronto, a coluna de abastecimento mostra "Integração em configuração" — a tela funciona normalmente só com manutenção.

## Deploy no Render

### 1. Criar o serviço

- No Render, **New → Web Service**, aponte para este código (repositório Git ou upload manual).
- Runtime: **Node**. Build command: `npm install`. Start command: `npm start`.
- Ou simplesmente use o `render.yaml` incluído (Render detecta e cria o serviço automaticamente via "Blueprint").

### 2. Variáveis de ambiente

No painel do serviço `painel-tv-rezende` → **Environment**:

| Variável | De onde vem |
|---|---|
| `SHAREPOINT_CLIENT_ID` | Copie do serviço `cromfolgas` existente no Render (mesma App Registration do Azure) |
| `SHAREPOINT_CLIENT_SECRET` | Idem |
| `SHAREPOINT_TENANT_ID` | Idem |
| `ABASTECIMENTO_API_URL` | URL completa do novo endpoint, ex.: `https://abast-56aa.onrender.com/api/painel-tv` |
| `ABASTECIMENTO_API_KEY` | Uma chave nova que você gera e configura **igual** nos dois lados (aqui e no app de abastecimento) |

Para gerar uma chave de API razoável, qualquer string aleatória longa serve, por exemplo via terminal:

```bash
openssl rand -hex 32
```

Até você configurar `ABASTECIMENTO_API_URL`/`ABASTECIMENTO_API_KEY`, o painel funciona normalmente mostrando só manutenção — não precisa esperar o abastecimento ficar pronto para colocar isso no ar.

### 3. Testar antes de apontar a TV

Depois do deploy, abra a URL do serviço (ex.: `https://painel-tv-rezende.onrender.com`) num navegador comum primeiro, confira se os 3 cards aparecem corretamente, e só depois configure a TV.

**Importante**: não consegui rodar `npm install`/`npm start` neste ambiente (o registro do npm bloqueou a instalação aqui), então o código não foi testado em execução — só revisado manualmente e validado contra os totais já conferidos da planilha (custo confirmado, tempo médio parado etc. batem com o cálculo feito em Python/pandas durante a análise). Recomendo rodar `npm install && npm start` localmente (ou simplesmente observar o primeiro deploy no Render) antes de deixar a TV ligada nela.

### 4. Configurar a TV

Qualquer TV com um navegador (Smart TV, Chromecast com Chrome, mini-PC, Fire TV Stick com navegador) ou um Chrome em modo kiosk apontando para a URL do serviço:

```bash
chrome --kiosk --incognito https://painel-tv-rezende.onrender.com
```

A página já se atualiza sozinha (busca novos dados a cada 5 min, dados em si só mudam a cada 30 min) e recarrega inteira a cada 6h por segurança — não precisa mexer em nada depois de configurada.

## Rodando localmente

```bash
npm install
cp .env.example .env   # preencha as credenciais
npm start
# abre em http://localhost:3000
```

## Plano free do Render — atenção

Se o serviço for criado no plano **free**, ele "dorme" após um período sem acessos, e o primeiro acesso depois disso demora alguns segundos para acordar. Para uma TV ligada o dia todo, isso não chega a ser um problema real (a própria TV mantém o acesso vivo a cada 5 min), mas se notar a tela "travando" ao acordar, considere migrar para um plano pago.

## Monitoramento / Rastreamento da frota (`/rastreamento`)

Embutida como a aba **Monitoramento** dentro da Central da Frota (`/frota`, num `<iframe src="/rastreamento?embed=1">`), e também acessível direto em `/rastreamento`. Analisa as planilhas exportadas do rastreador, com histórico:

- **Fora de horário** — viagens fora do expediente (seg–sex 08h–19h; sábado 08h–12h; domingo e feriado o dia todo; viagem que encosta no horário proibido conta inteira; ignora viagens de até 1 km). Feriados municipais/pontos facultativos são cadastrados na própria tela.
- **Motor ligado parado** — trechos com mais de 5 min de motor ligado parado; litros = horas × L/h (parâmetro editável na tela) e R$ = litros × preço médio pago no período (tabela `fuel_records` do sistema de abastecimento).
- **Importações** — cada planilha importada fica registrada (quem, quando, novas × já existentes) e o arquivo original é guardado como evidência (bucket privado `rast-evidencias`).
- **Usuários** — tela de administração de quem tem acesso (papel `admin`/`operador`, ativo/desativado) dentro do `rast_usuarios`; não é mais um login/senha à parte.

Sem duplicidade: o mesmo arquivo é recusado (hash SHA-256) e cada viagem/trecho é identificado por `veículo + início + fim`, então planilhas com períodos sobrepostos só acrescentam o que é novo. Todas as viagens/trechos são guardados (não só os alertas): mudar uma regra vale também para o histórico.

### Login único com a Central da Frota

Não existe mais login nem página de login próprios do Rastreamento. Ele usa a **mesma sessão** da Central da Frota: o cookie `frota_sess` (criado em `/frota/login`, via Microsoft, pelo `server/lib/frota.js`) é lido também pelo `server/lib/rastreamento.js` — por isso `FROTA_SESSION_SECRET`/`RAST_SESSION_SECRET` precisam ser o **mesmo valor** nas duas rotas. No 1º acesso de cada pessoa, ela é criada automaticamente em `rast_usuarios` como `operador` e `ativo`; só quem já é `admin` nessa tabela (ajustado na própria tela de **Usuários**) vê essa aba.

### Banco (Supabase, projeto Abast)

Tabelas `rast_usuarios`, `rast_importacoes`, `rast_viagens`, `rast_ociosidade`, `rast_config` e funções `rast_importar`, `rast_precos`. RLS ligado **sem políticas** — só o servidor do Frota (chave de serviço) acessa. O navegador nunca recebe chave do Supabase.

### Variáveis de ambiente no Render

| Variável | Valor |
|---|---|
| `RAST_SUPABASE_SERVICE_KEY` | Supabase → projeto **Abast** → Project Settings → API Keys → chave **secret** (`sb_secret_…`) ou a legada **service_role** |
| `FROTA_SESSION_SECRET` (ou `RAST_SESSION_SECRET`) | texto aleatório longo (ex.: `openssl rand -hex 32`) — tem que ser o **mesmo** usado pela Central da Frota, é a mesma sessão |
| `RAST_SUPABASE_URL` | opcional — padrão é o projeto Abast |

Sem essas variáveis, o painel da TV e a Central da Frota continuam funcionando normalmente; só a aba Monitoramento/`/rastreamento` mostra "não configurado".

## Indicadores — Gestão da manutenção (aba "Indicadores" em `/frota`)

Logo abaixo dos cards da frota, a área **Gestão da manutenção** mostra o que precisa de atenção (`server/lib/indicadoresGestao.js`, tela `public/indicadores-gestao.js`, rota `GET /api/frota/indicadores/gestao`):

- **Cards** (cada um leva para a tela certa): plano vencido/chegando, OS para aprovar (com o total pela menor cotação), OS em cotação, OS aprovadas sem pedido de pagamento, compras da rua a conferir e e-mails enviados nos últimos 30 dias (com falhas).
- **OS que precisam de aprovação:** OS em cotação em que alguém clicou "Pedir aprovação" e que têm pelo menos uma cotação. Mostra a menor cotação, há quantos dias espera e se a alçada é da Presidência (`FROTA_LIMITE_APROVACAO`); o botão diz "Aprovar" para quem pode aprovar aquele valor.
- **OS em cotação:** as demais OS na etapa de cotação, das mais antigas para as mais novas, com quantas cotações já têm.
- **Plano de manutenção:** contagem por situação e a lista do que está vencido ou chegando (até 15 itens).
- **E-mails:** quantos por tipo (compras da rua, aprovação, pagamento, alerta do plano), a partir de `frota_emails_log`.
- Se uma fonte falhar, só aquele bloco mostra o aviso. Sem mudança de banco.

## Locação (aba "Locação" em `/frota`)

Veículos e embarcações locados, com valor mensal, vindos do **Custos Fixos** (outro sistema, outro Supabase: `cuksaultanoskhctxsox`, tabela `alugueis`, tipos `Veículo` e `Embarcação`, placa no campo `tag`).

- **Acesso só de leitura:** o Frota não usa a chave do Custos Fixos. Lá existe a função `frota.locacoes()` (só as colunas necessárias, sem CPF/CNPJ) e o usuário `frota_leitura`, que só executa essa função (`database/006_custosfixos_frota_leitura.sql`, roda **no Custos Fixos**). O servidor conecta pelo pooler com `CUSTOSFIXOS_DB_URL` (`server/lib/locacaoCustosFixos.js`, dependência `pg`), cache de 10 min.
- **Dados do veículo** (marca, modelo, ano, setor) vêm do cadastro do Abast (`vehicles`), ligados pela placa.
- **Tela:** cards (quantidade, custo, valor médio, locadoras, embarcações, contratos a renovar), contratos vencidos ou vencendo em 60 dias, por tipo, por locadora, lista de veículos (contrato, dia de vencimento, situação), embarcações e **conferência** entre os sistemas: contrato sem cadastro no abastecimento, contrato de veículo cadastrado como próprio, e veículo marcado como locado no abastecimento sem contrato (barcos ficam fora da conferência porque os códigos são diferentes nos dois sistemas).
- **Sem `CUSTOSFIXOS_DB_URL`** (ou se o Custos Fixos não responder) a aba continua usando a planilha `VEICULOS_SHARE_URL`, como antes, com um aviso.

## Medição do posto (aba "Medição do posto" em `/frota`)

Para o financeiro conferir se o que o posto cobra (borderô ou cupons) bate com as requisições do sistema de abastecimento: mesma quantidade e mesmo valor.

- **Entrada:** borderô em PDF com texto (hoje o formato do Auto Posto Amanhecer; lê número da NC, emissão, código, tipo e valor e confere com o total impresso no rodapé) ou cupons digitados na tela (documento, data, combustível, valor; litros e placa são opcionais). PDF digitalizado e foto de cupom **não** são lidos sozinhos: digitar.
- **Comparação** (`server/lib/medicao.js`): casa cada documento com uma requisição do posto por **dia + valor + combustível** (o código impresso pelo posto, como LAN-CHA9, não identifica a requisição). A requisição pode estar até 2 dias antes/depois da nota. Passadas, da mais exata para a mais frouxa: confere → confere com data diferente → valor diferente (até 15%). O que sobra vira "nota sem requisição" ou "requisição sem nota".
- **Status considerados:** concluída, assinada (sem baixa) e pendente; anuladas e recusadas ficam de fora. "Assinada" aparece com aviso, porque o posto já cobra, mas a requisição ainda não foi concluída.
- **Excel exportado** (`exceljs`): aba **Resumo** no modelo do e-mail (título verde "MEDIÇÃO POSTO … DD/MM À DD/MM", colunas VEICULO / QTD ABASTECIMENTO / QTD LITROS / VALOR R$, agrupado pelo veículo ou bombona do sistema em ordem alfabética, linha "Total Geral" — valor = o que o posto cobra). Aba **Conferência**: uma linha por documento, com a coluna "Para onde foi o combustível". 
- **Destino das bombonas/carotes:** nas linhas de recarga de bombona/carote, lista as transferências (placa/máquina, litros, dia) feitas a partir dela. O sistema não liga a saída a uma recarga específica, então cada saída (`bombona_transfers` sem a observação "Abastecimento via Req…") é atribuída à última recarga da mesma bombona feita até o dia da transferência, ou seja, vale "até a próxima recarga" (olha até 30 dias depois do período). Sem saída registrada, mostra "Nenhuma transferência registrada".
- **Só lê o banco:** nada aqui altera requisição. Correção continua sendo feita pela TI.
- **Rotas** (login da Central da Frota): `GET /api/frota/medicao/postos`, `POST /api/frota/medicao/ler-pdf` (corpo = PDF), `POST /api/frota/medicao/comparar`, `POST /api/frota/medicao/exportar` (devolve o .xlsx).
- **Sem mudança de banco.** Novas dependências: `pdfjs-dist` (leitura do PDF) e `exceljs` (Excel com formatação).
- Os dados digitados ficam só na tela (não são gravados). Se o histórico das medições for necessário, vai precisar de tabela nova (`.sql` para o dono aplicar).

## Peças e serviços da rua (sub-aba "Compras da rua" da Manutenção em `/frota`)

Para os colaboradores de campo registrarem, na hora e pelo celular, toda compra feita fora (peça, serviço, borracharia, guincho…). Objetivo: nenhuma conta chegar ao financeiro sem a frota saber.

- **Link direto para o campo:** `/frota?aba=compras` (depois do login a pessoa volta para essa aba).
- **Campos:** placa (lista do Abast `vehicles`, aceita placa fora da lista com confirmação), data, categoria, KM, o que foi comprado, fornecedor, cidade, valor, forma de pagamento, nº da nota e **foto da nota (obrigatória)** ou PDF. A foto é reduzida no celular (máx. 1600 px) antes de subir.
- **Conferência:** cada lançamento entra como **A conferir**. Quem está em `FROTA_CONFERENTES` vê todos e pode **Conferir**, **Recusar** (com motivo) ou **Reabrir**; os demais veem só os próprios lançamentos. A nota abre pelo servidor (bucket privado).
- **Aviso por e-mail (opcional):** com `FROTA_EMAIL_REMETENTE` e `FROTA_EMAIL_AVISO` configurados, cada compra gera um e-mail com os dados e o link para conferir. Usa o mesmo app do Azure (`SHAREPOINT_*`), que precisa da permissão de aplicativo **Mail.Send**. Sem essas variáveis, nada é enviado e a tela funciona normalmente.
- **Banco:** aplicar `database/003_frota_compras_rua.sql` no Supabase Abast (tabela `frota_compras_rua` + bucket `frota-notas`). RLS ligado sem políticas: só o servidor acessa.
- **Rotas** (login da Central da Frota): `GET /api/frota/compras-rua/opcoes`, `GET /api/frota/compras-rua`, `POST /api/frota/compras-rua`, `GET /api/frota/compras-rua/:id/nota`, `POST /api/frota/compras-rua/:id/conferir`.

## Ordens de serviço (sub-aba "Ordens de serviço" da Manutenção em `/frota`)

A aba **Manutenção** tem sub-abas: **Painel** (gráficos da planilha importada, como antes), **Ordens de serviço**, **Compras da rua** e **Plano de manutenção**. Endereço: `/frota?aba=manutencao&sub=os&os=<id>`.

Etapas de cada OS:

1. **Inserção:** placa, centro de custo (sugere o setor do veículo), KM e horímetro (sugere o último informado no abastecimento), tipo (corretiva, preventiva, preditiva), data de entrada, oficina e descrição. A OS recebe o número `OS-AAAA-NNNN`.
2. **Cotação:** um ou mais fornecedores com valor, prazo e orçamento anexado (foto ou PDF). "Pedir aprovação por e-mail" manda as cotações para quem aprova. Ao aprovar uma cotação, a OS passa para o pagamento.
3. **Pedido de pagamento:** forma de pagamento, vencimento, nº e anexo da nota fiscal. Vai por e-mail para o grupo do financeiro (`FROTA_EMAIL_FINANCEIRO`).
4. **Conclusão:** data e KM de saída (não aceita KM menor que o de entrada).

Também dá para **corrigir os dados** ou **cancelar** (com motivo) enquanto a OS está aberta. Tudo fica na **linha do tempo** da OS.

**Quem pode o quê** (variáveis no Render, e-mails separados por vírgula; vazio = qualquer pessoa logada):

| Variável | Para quê |
|---|---|
| `FROTA_GESTORES` | Abrir OS, incluir cotação, pedir pagamento, concluir, cancelar |
| `FROTA_APROVADORES` | Aprovar cotação até o limite (vazio = qualquer gestor) |
| `FROTA_LIMITE_APROVACAO` | Valor em R$ acima do qual só a Presidência aprova (vazio = sem alçada) |
| `FROTA_APROVADORES_PRESIDENCIA` | Presidência: aprova qualquer valor e recebe o pedido de aprovação acima do limite |
| `FROTA_EMAIL_FINANCEIRO` | Grupo do financeiro que recebe o pedido de pagamento |

E-mails só saem com `FROTA_EMAIL_REMETENTE` configurado e o app do Azure com permissão Mail.Send.

**Banco:** aplicar `database/004_frota_os.sql` (depois do 003) no Supabase Abast. Rotas: `GET /api/frota/os/opcoes`, `GET /api/frota/os/ultimo-km?placa=`, `GET /api/frota/os`, `GET /api/frota/os/:id`, `POST /api/frota/os`, `POST /api/frota/os/:id/{editar,cotacoes,pedir-aprovacao,aprovar,pagamento,concluir,cancelar}`, `POST /api/frota/os/:id/cotacoes/:cid/remover`, `GET /api/frota/os/:id/cotacoes/:cid/anexo`, `GET /api/frota/os/:id/nf`.

## Plano de manutenção (sub-aba "Plano de manutenção" da Manutenção em `/frota`)

Calendário das preventivas da frota. Endereço: `/frota?aba=manutencao&sub=plano`.

- **Item do plano** = um serviço de um veículo (ex.: troca de óleo) com intervalo em **KM**, **horas de horímetro** e/ou **dias**; vence o que chegar primeiro. Cada intervalo tem um aviso (padrão 1.000 km, 50 h, 15 dias). No cadastro dá para marcar **várias placas de uma vez** (também por setor).
- **Base do cálculo:** a última execução (data, KM, horímetro). KM e horímetro atuais = o maior valor informado no sistema de abastecimento (`requests`); sem abastecimento, usa o KM do cadastro do veículo.
- **Situação:** vencida, próxima (dentro do aviso), em dia ou "sem última execução" (falta base para calcular).
- **Calendário do mês:** KM e horas viram data prevista pela média de uso dos últimos 60 dias; as vencidas aparecem no dia de hoje.
- **Gerar OS:** abre uma OS preventiva já preenchida e ligada ao item. Quando essa OS é **concluída**, o item se renova sozinho (data e KM de saída viram a nova base). Se a OS for cancelada, o item volta a ficar livre. "Feito" registra uma execução feita sem OS.
- **Alerta diário por e-mail** (segunda a sábado, 7h de Santarém) com as vencidas e próximas, para `FROTA_EMAIL_PLANO`. O GitHub Actions (`.github/workflows/alerta-plano.yml`) chama `POST /api/frota/plano/alerta` com o cabeçalho `X-Cron-Token`. Configure:
  - Render: `FROTA_CRON_TOKEN` (texto aleatório longo) e `FROTA_EMAIL_PLANO`.
  - GitHub → Settings → Secrets and variables → Actions: `FROTA_URL` (ex.: `https://frota-xyni.onrender.com`) e `FROTA_CRON_TOKEN` (o mesmo valor).
  - Um gestor também pode mandar na hora pelo botão "Enviar alerta".
- **E-mails enviados** (compras da rua, aprovação, pagamento, alerta do plano) ficam registrados em `frota_emails_log`, para os Indicadores.
- **Banco:** aplicar `database/005_frota_plano.sql` (depois do 004) no Supabase Abast.
- **Rotas:** `GET /api/frota/plano`, `POST /api/frota/plano`, `POST /api/frota/plano/:id/{editar,executado,ativo,gerar-os}`, `POST /api/frota/plano/alerta`.
