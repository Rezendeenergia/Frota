-- =====================================================================
-- 006 — Leitura das locações do Custos Fixos pela Central da Frota
-- =====================================================================
-- ATENÇÃO: este arquivo roda no Supabase do CUSTOS FIXOS
-- (projeto cuksaultanoskhctxsox), NÃO no Abast.
--
-- O que faz:
--   * cria o schema "frota" com a função frota.locacoes(), que devolve só
--     os contratos de Veículo e Embarcação que não estão inativos, e só
--     as colunas que a frota precisa (sem CPF/CNPJ, caução, observações);
--   * cria o usuário "frota_leitura", que só consegue executar essa função
--     (não lê nenhuma tabela diretamente).
--
-- Pode rodar mais de uma vez sem problema.
--
-- Depois de rodar, defina a senha do usuário À PARTE (não salve a senha
-- em arquivo nem no GitHub):
--     alter role frota_leitura with password 'UMA-SENHA-FORTE';
-- e coloque no Render (serviço Frota) a variável CUSTOSFIXOS_DB_URL:
--     postgresql://frota_leitura.cuksaultanoskhctxsox:UMA-SENHA-FORTE@aws-0-sa-east-1.pooler.supabase.com:6543/postgres
-- (o endereço do pooler aparece em Project Settings > Database > Connection
--  string > Transaction pooler; troque só o usuário e a senha.)
-- =====================================================================

create schema if not exists frota;

create or replace function frota.locacoes()
returns table (
  id             integer,
  tipo           text,
  tag            text,
  descricao      text,
  fornecedor     text,
  regional       text,
  localidade     text,
  status         text,
  valor          numeric,
  data_inicio    date,
  data_fim       date,
  dia_vencimento smallint,
  centro_custo   text,
  obra           text,
  equipe         text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select a.id, a.tipo::text, a.tag::text, a.finalidade::text, a.fornecedor::text,
         a.regional::text, a.localidade::text, a.status::text, a.valor,
         a.data_inicio, a.data_fim, a.dia_vencimento,
         a.centro_custo::text, a.obra::text, a.equipe::text
    from public.alugueis a
   where a.deleted_at is null
     and a.tipo in ('Veículo', 'Embarcação')
     and coalesce(a.status, '') <> 'Inativo'
   order by a.tipo, a.tag;
$$;

-- Ninguém executa a função, a não ser o usuário da frota.
revoke all on function frota.locacoes() from public;
revoke all on function frota.locacoes() from anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'frota_leitura') then
    create role frota_leitura login;
  end if;
end $$;

grant usage on schema frota to frota_leitura;
grant execute on function frota.locacoes() to frota_leitura;

-- Conferência (deve listar os contratos de veículos e embarcações):
-- select * from frota.locacoes();
