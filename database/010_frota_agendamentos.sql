-- Agendamento de manutenção no retorno da operação.
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 009.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- Caminhões, carros, motos e máquinas ficam nas localidades e voltam para a
-- base de tempos em tempos. O agendamento marca no calendário o dia em que o
-- veículo volta e vai fazer a manutenção; a OS gerada a partir dele fica
-- ligada, e a conclusão da OS dá o agendamento como feito.

create table if not exists frota_agendamentos (
  id         bigint generated always as identity primary key,
  placa      text not null,
  data       date not null,
  obs        text,
  status     text not null default 'agendado' check (status in ('agendado', 'feito', 'cancelado')),
  os_id      bigint references frota_os (id) on delete set null,
  criado_por text not null,
  criado_em  timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists frota_agendamentos_data_idx on frota_agendamentos (data);
create index if not exists frota_agendamentos_placa_idx on frota_agendamentos (placa);

alter table frota_agendamentos enable row level security;
