# Migrações do banco de dados

Projeto Supabase: **Abast** (`horvznvaytzhwrmwjwxv`)

Cada arquivo `.sql` é idempotente (pode rodar de novo sem efeitos colaterais).  
Aplique no **SQL Editor do Supabase** na ordem numérica.

| Arquivo | Descrição | Aplicado? |
|---------|-----------|-----------|
| `001_frota_manut_registros.sql` | Tabela `frota_manut_registros` — histórico de manutenção importado via CSV | ☐ |
| `002_frota_manut_fornecedor_vu_qtd.sql` | Fornecedor, valor unitário e quantidade em `frota_manut_registros` | ☐ |
| `003_frota_compras_rua.sql` | Tabela `frota_compras_rua` + pasta privada `frota-notas` — peças e serviços comprados na rua | ☑ aplicado em 15/12/2026 |
| `004_frota_os.sql` | Tabelas `frota_os`, `frota_os_cotacoes`, `frota_os_historico` — ordens de serviço em etapas (rodar depois do 003) | ☑ aplicado em 15/12/2026 |
| `005_frota_plano.sql` | Tabela `frota_plano_itens` (plano de manutenção), `frota_os.plano_item_id` e `frota_emails_log` (e-mails enviados) | ☑ aplicado em 15/12/2026 |
| `006_custosfixos_frota_leitura.sql` | **Roda no Supabase do Custos Fixos** (`cuksaultanoskhctxsox`), não no Abast: função `frota.locacoes()` e usuário `frota_leitura`, que só lê os contratos de veículos e embarcações para a aba Locação. Depois defina a senha à parte e preencha `CUSTOSFIXOS_DB_URL` no Render | ☑ aplicado em 16/12/2026 |
| `007_frota_veiculos.sql` | Tabelas `frota_veiculos` (documentos, licenciamento, valor NF/FIPE e localidade de cada veículo) e `frota_localidades_hist` (histórico de localidade) + pasta privada `frota-docs` (CRLVs em PDF) — aba Veículos | ☑ aplicado em 16/12/2026 |
| `008_frota_plano_modelos.sql` | Modelos de plano por tipo de veículo (`frota_plano_modelos`, `frota_plano_modelo_itens`, já com a Escavadeira CAT 320), leituras de horímetro/KM informadas na tela (`frota_leituras`), média de uso por dia (`frota_veiculo_uso`) e colunas `modelo_id`, `modelo_item_id`, `unico` em `frota_plano_itens` | ☑ aplicado em 17/12/2026 |
| `009_frota_checklist.sql` | Lista de checagem: coluna `checklist` em `frota_plano_itens` e tabela `frota_os_checklist` (itens da OS marcados feito / não feito) | ☑ aplicado em 18/12/2026 |
| `010_frota_agendamentos.sql` | Retorno da operação agendado: tabela `frota_agendamentos` (placa, data, status agendado / feito / cancelado, OS ligada) | ☑ aplicado em 18/12/2026 |
| `011_frota_checagem_diaria.sql` | Checagem diária das máquinas pelo celular: `frota_checagem_qr` (código do QR de cada máquina) e `frota_checagens` (itens OK/problema, fotos, horímetro, OS corretiva) | ☑ aplicado em 18/12/2026 |
| `012_frota_checagem_matricula.sql` | Checagem diária: colunas `matricula`, `foto_operador` e `foto_operador_tipo` em `frota_checagens` (quem fez = matrícula + foto) | ☑ aplicado em 21/12/2026 |
| `013_frota_compras_os.sql` | Compras da OS: tabelas `frota_obras`, `frota_fornecedores`, `frota_pecas`, `frota_fornecedor_pecas` e `frota_config`; obra, peças e pedido de 9 dígitos em `frota_os` (e pedido em `frota_compras_rua`); funções `frota_incluir_cotacao` e `frota_cadastrar_pecas`. Preenche os cadastros com as cotações e o histórico que já existem. **Aplicar antes de publicar o código** | ☑ aplicado em 22/12/2026 |
| `015_frota_checagem_veiculos.sql` | Checagem diária de caminhões, caminhonetes e carros: colunas `km`, `categoria` e `fotos_lados` (4 fotos, uma de cada lado) em `frota_checagens` | ☑ aplicado em 22/12/2026 |
| `016_frota_usos.sql` | Uso dos veículos: tabela `frota_usos` (quem pegou, quando devolveu, KM e fotos dos 4 lados) e funções `frota_uso_pegar` e `frota_uso_devolver`. Sem ele, o QR continua só com a checagem diária | ☑ aplicado em 22/12/2026 |
