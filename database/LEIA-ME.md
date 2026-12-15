# Migrações do banco de dados

Projeto Supabase: **Abast** (`horvznvaytzhwrmwjwxv`)

Cada arquivo `.sql` é idempotente (pode rodar de novo sem efeitos colaterais).  
Aplique no **SQL Editor do Supabase** na ordem numérica.

| Arquivo | Descrição | Aplicado? |
|---------|-----------|-----------|
| `001_frota_manut_registros.sql` | Tabela `frota_manut_registros` — histórico de manutenção importado via CSV | ☐ |
| `002_frota_manut_fornecedor_vu_qtd.sql` | Fornecedor, valor unitário e quantidade em `frota_manut_registros` | ☐ |
| `003_frota_compras_rua.sql` | Tabela `frota_compras_rua` + pasta privada `frota-notas` — peças e serviços comprados na rua | ☐ |
