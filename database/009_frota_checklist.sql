-- Lista de checagem da manutenção (plano e OS).
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 008.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- Cada item do plano pode ter uma lista de itens a verificar/trocar naquela
-- manutenção (ex.: "Revisão 10.000 km" → óleo, filtros, freios, pneus…).
-- Quando a OS é gerada pelo plano, a lista vira o checklist da OS, onde cada
-- item é marcado como feito (ou não feito, com observação).

alter table frota_plano_itens add column if not exists checklist jsonb not null default '[]'::jsonb;

create table if not exists frota_os_checklist (
  id        bigint generated always as identity primary key,
  os_id     bigint not null references frota_os (id) on delete cascade,
  item      text not null,
  grupo     text,                 -- de onde veio: serviço do plano, "Verificar quando necessário"…
  ordem     integer not null default 0,
  situacao  text not null default 'pendente' check (situacao in ('pendente', 'feito', 'nao_feito')),
  obs       text,
  marcado_por text,
  marcado_em  timestamptz
);
create index if not exists frota_os_checklist_os_idx on frota_os_checklist (os_id, ordem, id);

alter table frota_os_checklist enable row level security;
