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
| `005_frota_plano.sql` | Tabela `frota_plano_itens` (plano de manutenção), `frota_os.plano_item_id` e `frota_emails_log` (e-mails enviados) | ☐ |
