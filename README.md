# Central da Frota — Rezende Energia

Sistema da frota em `/frota` (login Microsoft corporativo): Indicadores, Locação, Abastecimento, Medição do posto, Manutenção (painel, ordens de serviço, compras da rua e plano de manutenção).

Um serviço Node/Express no Render. O endereço raiz (`/`) leva para `/frota`. O antigo painel de TV (`/` com `/api/painel`) foi retirado.

## Estrutura

```
server/
├── index.js                     # Express: rotas da Central e arquivos de public/
└── lib/
    ├── frota.js                 # Login e rotas /api/frota (dados, manutenção, medição…)
    ├── frotaService.js          # Indicadores e Locação (planilha de veículos ou Custos Fixos)
    ├── abastecimentoService.js  # Consome GET /api/painel-tv do sistema de abastecimento (X-API-Key)
    ├── sharepoint.js            # Microsoft Graph (planilhas do SharePoint, e-mail)
    ├── locacaoCustosFixos.js    # Contratos de locação vindos do Custos Fixos (desligado: LOCACAO_DO_FINANCEIRO)
    ├── veiculoId.js             # TAG, placa, modelo e cor de cada veículo; troca TAG por placa
    ├── cadastros.js            # Fornecedores, peças, obras, regra de cotações e rateio por obra
    ├── comprasRegras.js        # Cotações mínimas por faixa e divisão do valor entre obras (sem banco)
    ├── planilhaObras.js        # Lê o Planejador de Obras (.xlsx)
    └── comprasRua.js, manutencaoOs.js, planoManutencao.js, medicao.js, frotaComum.js
public/
└── frota.html, frota-login.html, frota.js, compras-rua.js, manutencao-os.js, plano-manutencao.js, cadastros.js, medicao.js
```

## Variáveis de ambiente básicas

| Variável | De onde vem |
|---|---|
| `SHAREPOINT_CLIENT_ID` / `SECRET` / `TENANT_ID` | Mesma App Registration do Azure dos outros sistemas |
| `ABASTECIMENTO_API_URL` / `ABASTECIMENTO_API_KEY` | Endpoint `/api/painel-tv` do sistema de abastecimento e a chave combinada nos dois lados |
| `VEICULOS_SHARE_URL` | Planilha de veículos do SharePoint (usada pela Locação quando o Custos Fixos não está configurado) |

As variáveis de cada módulo estão nas seções abaixo e no `CLAUDE.md`.

## Rodando localmente

```bash
npm install
npm start
# abre em http://localhost:3000/frota
```

## Plano free do Render

No plano **free** o serviço "dorme" após um tempo sem acessos, e o primeiro acesso depois disso demora alguns segundos.

## Rastreamento (retirado)

A página `/rastreamento` (aba Monitoramento: importação das planilhas do rastreador, viagens fora do horário, motor ligado parado, custos e usuários) foi retirada a pedido do dono (dez/2026). `/rastreamento` agora leva para `/frota`. As tabelas `rast_*` e `cust_*`, as funções `rast_importar`/`rast_precos` e o bucket `rast-evidencias` no Abast **não foram apagadas** pelo código; só o dono decide se e quando apagar.

As variáveis `RAST_SUPABASE_SERVICE_KEY`, `RAST_SUPABASE_URL` (opcional) e `FROTA_SESSION_SECRET`/`RAST_SESSION_SECRET` continuam **obrigatórias**: a Central da Frota usa as mesmas para o banco Abast e para a sessão.

## Indicadores — Gestão da manutenção (aba "Indicadores" em `/frota`)

Logo abaixo dos cards da frota, a área **Gestão da manutenção** mostra o que precisa de atenção (`server/lib/indicadoresGestao.js`, tela `public/indicadores-gestao.js`, rota `GET /api/frota/indicadores/gestao`):

- **Cards** (cada um leva para a tela certa): plano vencido/chegando, OS para aprovar (com o total pela menor cotação), OS em cotação, OS aprovadas sem pedido de pagamento, compras da rua a conferir e e-mails enviados nos últimos 30 dias (com falhas).
- **OS que precisam de aprovação:** OS em cotação em que alguém clicou "Pedir aprovação" e que têm pelo menos uma cotação. Mostra a menor cotação, há quantos dias espera e se a alçada é da Presidência (`FROTA_LIMITE_APROVACAO`); o botão diz "Aprovar" para quem pode aprovar aquele valor.
- **OS em cotação:** as demais OS na etapa de cotação, das mais antigas para as mais novas, com quantas cotações já têm.
- **Plano de manutenção:** contagem por situação e a lista do que está vencido ou chegando (até 15 itens).
- **E-mails:** quantos por tipo (compras da rua, aprovação, pagamento, alerta do plano), a partir de `frota_emails_log`.
- Se uma fonte falhar, só aquele bloco mostra o aviso. Sem mudança de banco.

## Identificação do veículo: TAG, placa, modelo e cor

A **TAG** (`vehicles.equipment_id` do Abast, ex.: CAM07, RET01) é o código padrão: é o que se vê, busca e escolhe em todas as telas, sempre junto de placa, modelo e cor (`vehicles.color`).

- **A chave gravada continua sendo a placa** (`frota_os.placa`, `frota_plano_itens.placa`…), porque é ela que liga a Central ao abastecimento e ao histórico. Trocar a TAG no cadastro não perde nada.
- **Telas** (`public/veiculo-id.js`): `veicHtml` (completo), `veicCurto` (títulos), `veicCodigo` (só a TAG), `veicTexto` (uma linha), `veicBusca` (filtros), `veicResolver` (TAG ou placa digitada → placa) e `veicOpcoes` (listas de escolha). Tela nova usa essas funções em vez de escrever a placa. Dados em `GET /api/frota/veiculos-id`.
- **Servidor** (`server/lib/veiculoId.js`): `identificar(placa)` para e-mails e folha de QR; `placaDe(texto)` ao gravar, para aceitar a TAG.
- **TAG repetida** em dois veículos ativos não serve para escolher: o sistema pede a placa. Sem TAG ou sem cor, a tela diz isso, e a aba Veículos › Pendências lista o que falta.

## Veículos (aba "Veículos" em `/frota`)

Cadastro completo da frota: junta o cadastro do abastecimento (`vehicles` do Abast), os documentos e a localidade guardados na Central (`frota_veiculos`) e os contratos do Custos Fixos (`server/lib/veiculos.js`, tela `public/veiculos.js`, SQL `database/007_frota_veiculos.sql`).

- **Frota completa:** lista com busca (TAG, placa, modelo, cor, RENAVAM, chassi), filtros (categoria, localidade, propriedade, setor) e CSV. Cards: itens, patrimônio (soma do valor NF/FIPE dos próprios), licenciamento atrasado/vencendo em 30 dias e itens com pendência.
- **Ficha do veículo** (clique na linha ou `/frota?aba=veiculos&v=<placa>`): cadastro, documentos (RENAVAM, chassi, UF, nome no CRLV, último exercício pago, vencimento do licenciamento, valor NF/FIPE, CRLV em PDF, com botão **Baixar CRLV** para imprimir), localidade com histórico, contrato do Custos Fixos, OS, plano de manutenção e últimos abastecimentos.
- **Vencimentos:** licenciamento por mês e lista com a situação (atrasado, vence em até 30 dias, em dia, a confirmar).
- **Localidades:** veículos por localidade e lista do que precisa atualizar (sem localidade ou sem atualizar há mais de 30 dias). Qualquer pessoa logada pode informar onde o veículo está; cada mudança fica em `frota_localidades_hist` com data e autor.
- **Pendências:** o que falta em cada cadastro (fora do abastecimento, sem TAG, TAG repetida, sem cor, sem RENAVAM/chassi/CRLV, licenciamento atrasado, sem setor, sem localidade, próprio sem valor NF/FIPE, locado sem contrato no Custos Fixos).
- **Importar** (só o setor de frota): recebe o `index.html` do site antigo da frota, lê as listas de veículos e CRLVs e grava em `frota_veiculos` e na pasta privada `frota-docs`. Pode repetir: atualiza pelo código (placa ou código do equipamento) e não sobrescreve localidade já informada na Central. Os dados do arquivo (RENAVAM, chassi, CRLVs) não entram no repositório.
- Editar documentos e enviar CRLV: só gestores. Código do item = placa sem traço; sem placa, o código do equipamento.

## Locação (aba "Locação" em `/frota`, desligada)

**Desligada em dez/2026 a pedido do dono.** Com `LOCACAO_DO_FINANCEIRO = false` em `server/lib/locacaoCustosFixos.js`, a Central não consulta o Custos Fixos: somem a aba, a coluna e o contrato na aba Veículos e o custo de locação nos Indicadores, que passam a contar os veículos pelo cadastro (`vehicles`). Os veículos locados continuam no cadastro, com OS, plano e abastecimento. Para voltar, mude para `true`; o resto desta seção vale com ela ligada.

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
- **Conferência:** cada lançamento entra como **A conferir**. Quem tem o cargo Solicitante no portal (ou está em `FROTA_CONFERENTES`, nas regras antigas) vê todos e pode **Conferir**, **Recusar** (com motivo) ou **Reabrir**; os demais veem só os próprios lançamentos. A nota abre pelo servidor (bucket privado).
- **Aviso por e-mail (opcional):** com `FROTA_EMAIL_REMETENTE` e `FROTA_EMAIL_AVISO` configurados, cada compra gera um e-mail com os dados e o link para conferir. Usa o mesmo app do Azure (`SHAREPOINT_*`), que precisa da permissão de aplicativo **Mail.Send**. Sem essas variáveis, nada é enviado e a tela funciona normalmente.
- **Banco:** aplicar `database/003_frota_compras_rua.sql` no Supabase Abast (tabela `frota_compras_rua` + bucket `frota-notas`). RLS ligado sem políticas: só o servidor acessa.
- **Rotas** (login da Central da Frota): `GET /api/frota/compras-rua/opcoes`, `GET /api/frota/compras-rua`, `POST /api/frota/compras-rua`, `GET /api/frota/compras-rua/:id/nota`, `POST /api/frota/compras-rua/:id/conferir`.

## Ordens de serviço (sub-aba "Ordens de serviço" da Manutenção em `/frota`)

A aba **Manutenção** tem sub-abas: **Painel** (gráficos da planilha importada, como antes), **Ordens de serviço**, **Compras da rua** e **Plano de manutenção**. Endereço: `/frota?aba=manutencao&sub=os&os=<id>`.

Etapas de cada OS:

1. **Inserção:** veículo (TAG ou placa), **obra** (uma ou várias, com a parte de cada uma), KM e horímetro (sugere o último informado no abastecimento), tipo (corretiva, preventiva, preditiva), data de entrada, oficina, descrição e peças pedidas (opcional). A OS recebe o número `OS-AAAA-NNNN` e o **pedido de compra** de 9 dígitos.
2. **Cotação:** fornecedores com valor (ou o preço de cada peça, que o sistema soma), prazo e orçamento anexado (foto ou PDF). A tela mostra quem já vendeu as peças pedidas e por quanto. "Pedir aprovação por e-mail" só funciona com o mínimo de cotações da faixa. Ao aprovar uma cotação, a OS passa para o pagamento.
3. **Pagamento:** o pedido nasce sozinho na aprovação e cai na tela **Pagamentos**, com pedido, fornecedor, valor, obra, método e vencimento (dia da aprovação + prazo do fornecedor) vindos do cadastro. O financeiro também recebe o e-mail na aprovação. O sistema **não movimenta dinheiro**: o financeiro paga e registra a forma, o nº e o anexo da nota fiscal. Se os dados de pagamento do fornecedor mudarem depois da aprovação, a tela avisa.
4. **Conclusão:** data e KM de saída (não aceita KM menor que o de entrada).

Também dá para **corrigir os dados** ou **cancelar** (com motivo) enquanto a OS está aberta. Tudo fica na **linha do tempo** da OS.

**Obra e rateio:** a obra substitui o centro de custo (o que já estava gravado em `frota_os.centro_custo` continua lá). Várias obras dividem a OS por %, somando 100%; sem %, divide por igual. "Não é de obra (sede, diretoria)" pede o setor. OS aberta pelo plano ou pela checagem diária nasce sem obra, e o servidor cobra antes da aprovação. A sub-aba **Rateio por obra** (`GET /api/frota/rateio`) soma o valor aprovado por obra no período, com CSV; compras da rua não entram, porque não têm obra.

**Pedido de compra (9 dígitos):** um por OS e um por compra da rua, da mesma sequência (`frota_pedido_seq`, a partir de 100000001), então nunca se repete.

**Cotações mínimas:** até R$ 200, 1; até R$ 500, 2; acima, 3. Quem decide a faixa é a **maior** cotação da OS, e duas do mesmo fornecedor contam como uma. O servidor confere ao pedir a aprovação e de novo ao aprovar. As faixas mudam na tela Cadastros › Regra de cotações, só por quem aprova qualquer valor ou é super admin no portal (`frota_config`).

**Cadastros** (`/frota?aba=cadastros`, `server/lib/cadastros.js`, tela `public/cadastros.js`): fornecedores (CNPJ, contato, método, dados e prazo de pagamento, o que se compra dele), peças (quem vende e o último preço), obras e regra de cotações. Fornecedor e peça usados numa OS ou cotação são guardados sozinhos, sem repetir por acento, maiúscula ou pontuação (`frota_chave`). As obras vêm do Planejador de Obras da operação, em "Atualizar pela planilha": inclui e atualiza pelo número (coluna NOTA), nunca apaga, e só as não encerradas aparecem ao abrir a OS. Quem mexe: solicitantes, compradores, financeiro e super admin.

**Telas Aprovações e Pagamentos** (`server/lib/filasOs.js`, `public/filas-os.js`, rota `GET /api/frota/filas`): ficam no menu e em botões no alto dos Indicadores, com a quantidade esperando. *Aprovações* (`/frota?aba=aprovacoes`) mostra as OS com aprovação pedida, com todas as cotações e o botão Aprovar nas que cabem no limite da pessoa. *Pagamentos* (`/frota?aba=pagamentos`) mostra as OS aprovadas esperando o financeiro. Só aparecem para quem tem o cargo; super admin do portal vê as duas, mas só aprova ou paga se também tiver o cargo. Com o controle por cargo desligado, valem as variáveis `FROTA_*`.

**Quem pode o quê** é definido por cargo no **Portal Rezende**, em Acessos › Central da Frota (`server/lib/acessos.js`). Uma pessoa pode ter vários cargos; quem não tem cargo só consulta:

| Cargo no portal | Para quê |
|---|---|
| Solicitantes (Frota) | Abrir, corrigir, concluir e cancelar OS, lista de checagem, plano, veículos, auditoria da checagem diária, histórico importado e conferência das compras da rua |
| Cotação (compradores) | Incluir e remover cotação, pedir aprovação |
| Aprovação (Presidente e quem ele autorizar) | Aprovar a cotação até o limite da pessoa (vazio = qualquer valor); recebe o pedido de aprovação |
| Pagamento (financeiro) | Registrar o pagamento da OS aprovada; recebe o aviso por e-mail na aprovação |

Continuam abertos a qualquer pessoa logada: consultar, lançar compra da rua, informar localidade e leitura de KM/horímetro. A checagem diária pelo QR code continua sem login.

**Como ligar:** (1) no Render, serviço Frota, criar `INTEGRACAO_TOKEN` com o mesmo valor do serviço PortalRez; (2) no portal, cadastrar as pessoas e clicar em **Ligar controle**. Mudanças no portal valem em até 1 minuto. Se o portal cair, a última resposta vale por 12 horas; sem nenhuma resposta, ninguém altera nada até ele voltar (consultar continua funcionando).

**Regras antigas** (valem sem `INTEGRACAO_TOKEN` ou com o controle desligado no portal; variáveis no Render, e-mails separados por vírgula; vazio = qualquer pessoa logada):

| Variável | Para quê |
|---|---|
| `FROTA_GESTORES` | Abrir OS, incluir cotação, pedir pagamento, concluir, cancelar |
| `FROTA_APROVADORES` | Aprovar cotação até o limite (vazio = qualquer gestor) |
| `FROTA_LIMITE_APROVACAO` | Valor em R$ acima do qual só a Presidência aprova (vazio = sem alçada) |
| `FROTA_APROVADORES_PRESIDENCIA` | Presidência: aprova qualquer valor e recebe o pedido de aprovação acima do limite |
| `FROTA_EMAIL_FINANCEIRO` | Grupo do financeiro que recebe o pedido de pagamento (vale também com o controle ligado; vazio = quem tem o cargo Pagamento) |

E-mails só saem com `FROTA_EMAIL_REMETENTE` configurado e o app do Azure com permissão Mail.Send.

**Banco:** aplicar `database/004_frota_os.sql` (depois do 003) e `database/013_frota_compras_os.sql` no Supabase Abast. O 013 precisa estar aplicado **antes** de publicar este código. Rotas: `GET /api/frota/os/opcoes`, `GET /api/frota/os/ultimo-km?placa=`, `GET /api/frota/os`, `GET /api/frota/os/:id`, `POST /api/frota/os`, `POST /api/frota/os/:id/{editar,cotacoes,pedir-aprovacao,aprovar,pagamento,concluir,cancelar}`, `POST /api/frota/os/:id/cotacoes/:cid/remover`, `GET /api/frota/os/:id/cotacoes/:cid/anexo`, `GET /api/frota/os/:id/nf`.

## Plano de manutenção (sub-aba "Plano de manutenção" da Manutenção em `/frota`)

Calendário das preventivas da frota. Endereço: `/frota?aba=manutencao&sub=plano`.

- **Item do plano** = um serviço de um veículo (ex.: troca de óleo) com intervalo em **KM**, **horas de horímetro** e/ou **dias**; vence o que chegar primeiro. Cada intervalo tem um aviso (padrão 1.000 km, 50 h, 15 dias). No cadastro dá para marcar **várias placas de uma vez** (também por setor).
- **Base do cálculo:** a última execução (data, KM, horímetro). KM e horímetro atuais vêm do abastecimento (`requests`, o maior valor informado) e das **leituras informadas na tela** (vista "Horímetro e KM", tabela `frota_leituras`): a leitura da tela mais recente vale como correção. Sem nenhum dos dois, usa o KM do cadastro do veículo.
- **Média de uso por dia** (horas/dia para máquinas, KM/dia para caminhões): a informada na vista "Horímetro e KM" (`frota_veiculo_uso`) vale mais que a calculada pelos últimos 60 dias. Com média, o valor lido é projetado até hoje e a data prevista = dia da leitura + (o que falta ÷ média).
- **Modelos por tipo** (`frota_plano_modelos` e `frota_plano_modelo_itens`): lista de serviços de um tipo de máquina/veículo (ex.: Escavadeira CAT 320, já cadastrada pelo SQL 008). Cada serviço é preventivo (entra no plano), checagem diária ou "quando necessário" (essas duas ficam só como checklist), e pode ser "só uma vez" (ex.: primeiras 50 h; sai do plano depois de feito). "Aplicar a veículos" cria os preventivos para as placas escolhidas, com o horímetro/KM atual de cada uma; opção "considerar em dia" põe a última execução no último múltiplo do intervalo. Não duplica o que a placa já tem pelo mesmo modelo.
- **Situação:** vencida, próxima (dentro do aviso), em dia ou "sem última execução" (falta base para calcular).
- **Calendário do mês:** um evento por veículo e dia (a revisão do marco: só os serviços que vencem naquele marco, ex.: a 500 h leva os de 500 h e os de 250 h e 50 h que também caem nas 500 h, mas não os de 1.000 h); as vencidas aparecem no dia de hoje. Na vista "Horímetro e KM", a coluna "Próxima revisão (kit)" mostra a data, o marco (ex.: 500 h) e o botão "Ver o kit". Clicando no evento: "Gerar uma OS com os marcados" (uma OS para a revisão inteira) ou "Registrar marcados como feitos".
- **Lista de checagem** (`frota_plano_itens.checklist`, SQL 009): cada manutenção do plano pode ter uma lista do que verificar/trocar (digitada, colada um por linha ou copiada de um modelo). Ao gerar a OS, a lista vira o checklist da OS (`frota_os_checklist`): cada item é marcado Feito / Não feito (com motivo) e dá para incluir itens na própria OS. A OS leva só os serviços da revisão: os "quando necessário" do modelo não entram sozinhos (dá para incluir na própria OS) e as checagens diárias ficam só no celular. A conclusão avisa se ficou item pendente.
- **Status da frota** (vista "Lista", a primeira do plano): todos os veículos ativos (menos bombonas), com categoria (máquina por horas, caminhão e leves por KM), horímetro/KM atual, próxima parada, retorno agendado, última preventiva feita (OS concluída) e status. Filtros: vencidas, próximas (já no ponto de cotar), agendadas, feitas nos últimos 30 dias, falta horímetro/KM e sem preventiva.
- **Máquinas: 8 h por dia e cotar 50 h antes**: sem média informada, máquina usa 8 h/dia para virar horas em data. Os itens têm aviso de 50 h: o calendário marca o dia de "cotar e comprar" (50 h antes) e o dia da parada.
- **Retorno da operação** (`frota_agendamentos`, SQL 010): agendar a data em que o veículo volta para a base; aparece no calendário com os serviços que vencem até a data do retorno; se nenhum vence, só os do próximo marco. A OS gerada do retorno fica ligada a ele e a conclusão da OS marca o retorno como feito.
- **Informar horímetro/KM com "dar base"**: ao informar a leitura, os serviços sem base ganham a base do último múltiplo do intervalo (itens únicos já passados saem do plano), para o plano começar certo.
- **Importar serviços do modelo por planilha** (`server/lib/planilhaModelo.js`): na tela do modelo, "Importar planilha" lê .xlsx/.xls/.csv (CSV com vírgula ou ponto e vírgula) com uma linha por serviço. Colunas pelo nome do cabeçalho: Serviço (obrigatória), Horas / KM / Dias (ou "Intervalo", que usa a medida do modelo e entende "500 h", "10.000 km"), Tipo (preventiva, diária, quando necessário), Grupo e Só uma vez. Serviço de 24 h ou menos (as de 10 h do fabricante) vira "diária" sozinho. Não grava nada: os serviços entram na tabela (mesmo nome atualiza a linha) para conferir e "Salvar modelo". "Baixar planilha modelo" (`GET /api/frota/plano/modelos/planilha-exemplo?medida=horas|km`) traz o formato com exemplos.
- **Checagem diária das máquinas** (`server/lib/checagemDiaria.js`, SQL 011): cada máquina tem um QR code colado na cabine que abre `/checagem/<código>` no celular, sem login. O colaborador informa a matrícula, tira uma foto do rosto (selfie, SQL 012) e o horímetro e marca cada item como OK ou Problema (com observação e foto, reduzida no celular). Os itens são as checagens diárias do modelo aplicado na máquina (sem modelo, uma lista padrão). O horímetro vira leitura do plano (`frota_leituras`). Na Central, a vista "Checagem diária" do plano mostra por dia quem fez (matrícula e foto), a hora, o horímetro, os problemas e as fotos, as máquinas sem checagem e o histórico de 90 dias da máquina; um problema vira OS corretiva (com os itens no checklist da OS) ou é marcado como resolvido. O calendário mostra um resumo por dia (feitas/máquinas e máquinas com problema). QR codes: gerar, imprimir (`/api/frota/checagem/qr/folha`) e trocar o código de uma máquina (o antigo para de funcionar). Envio sem login limitado a 200 por hora por IP (a frota sai da base pela mesma internet). A OS da revisão não leva mais as checagens diárias.
- **Checagem diária de caminhões, caminhonetes e carros** (SQL 015): o mesmo QR code, com lista própria por tipo (`categoriaChecagem` em `checagemDiaria.js`: máquina, caminhão ou caminhonete/carro; fora bombona, embarcação, moto, quadriciclo, motosserra e cadastro de teste). Caminhão: óleo do motor, filtro de ar, filtro racor (drenar), óleo do Munck, vidros, pneus e elétrica. Caminhonete e carro: água do radiador, óleo do motor, vidros, pneus e elétrica. Item terminado em "(se tiver)" aceita "Não tem" (ex.: Munck). No lugar do horímetro informam o KM (vira leitura do plano) e tiram 4 fotos obrigatórias, uma de cada lado (`frota_checagens.fotos_lados`, reduzidas no celular para 1024 px), vistas na auditoria. Se o veículo tiver modelo de plano com checagens diárias, valem as do modelo. O QR é ligado à placa, não à TAG; a folha impressa mostra a TAG do momento.
- **Uso dos veículos** (`server/lib/usoVeiculos.js`, SQL 016; caminhões, caminhonetes e carros, sem as máquinas): o mesmo QR code serve para pegar e devolver, sem login.
  - **Pegar:** matrícula, selfie, KM e 4 fotos. O primeiro do dia faz também a checagem diária na mesma tela, sem repetir foto; os próximos do dia só tiram as fotos.
  - **Devolver:** matrícula, KM e 4 fotos. Outra matrícula pode devolver (a tela pede confirmação e a Central mostra quem foi).
  - **Vários dias com a mesma pessoa:** o uso fica aberto e o QR oferece a checagem do dia. A Central mostra quem está com o veículo sem a checagem de hoje.
  - **Não devolveu:** quando outra pessoa pega, o uso anterior fecha com o KM e o horário de quem pegou, e o aviso fica na tela e no card dos Indicadores até alguém do setor marcar como visto.
  - **KM:** vira leitura do plano (`frota_leituras`). Menor que o último, ou mais de 3.000 km acima, pede confirmação.
  - **Tela "Uso dos veículos"** (`/frota?aba=uso`): "Agora" (com quem está cada um) e "Histórico" (por veículo, período, matrícula ou hora exata, para multas), com as fotos lado a lado: última devolução, ao pegar e ao devolver.
- **Gerar OS:** abre uma OS preventiva já preenchida e ligada ao item. Quando essa OS é **concluída**, todos os itens ligados a ela se renovam sozinhos (data e KM de saída viram a nova base). Se a OS for cancelada, o item volta a ficar livre. "Feito" registra uma execução feita sem OS.
- **Alerta diário por e-mail** (segunda a sábado, 7h de Santarém) com as vencidas e próximas, para `FROTA_EMAIL_PLANO`. O GitHub Actions (`.github/workflows/alerta-plano.yml`) chama `POST /api/frota/plano/alerta` com o cabeçalho `X-Cron-Token`. Configure:
  - Render: `FROTA_CRON_TOKEN` (texto aleatório longo) e `FROTA_EMAIL_PLANO`.
  - GitHub → Settings → Secrets and variables → Actions: `FROTA_URL` (ex.: `https://frota-xyni.onrender.com`) e `FROTA_CRON_TOKEN` (o mesmo valor).
  - Um gestor também pode mandar na hora pelo botão "Enviar alerta".
- **E-mails enviados** (compras da rua, aprovação, pagamento, alerta do plano) ficam registrados em `frota_emails_log`, para os Indicadores.
- **Banco:** aplicar `database/005_frota_plano.sql` (depois do 004) e `database/008_frota_plano_modelos.sql` no Supabase Abast. Sem o 008 o plano continua funcionando; só os modelos, leituras e médias ficam indisponíveis.
- **Rotas:** `GET /api/frota/plano`, `POST /api/frota/plano`, `POST /api/frota/plano/:id/{editar,executado,ativo,gerar-os}`, `POST /api/frota/plano/{executado-lote,gerar-os-lote}`, `GET /api/frota/plano/uso`, `POST /api/frota/plano/{leitura,media}` (leitura: qualquer pessoa logada; o resto: gestores), `GET|POST /api/frota/plano/modelos`, `POST /api/frota/plano/modelos/:id/aplicar`, `POST /api/frota/os/:id/checklist[/:cid[/remover]]`, `POST /api/frota/plano/alerta`.
