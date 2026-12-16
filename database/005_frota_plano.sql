-- Plano de manutenção (preventivas por veículo) e registro dos e-mails enviados.
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 004.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- Cada linha do plano = um serviço preventivo de um veículo (ex.: troca de
-- óleo a cada 10.000 km ou 180 dias). O sistema calcula a próxima data/KM/hora
-- a partir da última execução; quando a OS preventiva ligada ao item é
-- concluída, a última execução é atualizada sozinha.

create table if not exists frota_plano_itens (
  id                bigint generated always as identity primary key,
  placa             text not null,
  servico           text not null,
  intervalo_km      integer check (intervalo_km is null or intervalo_km > 0),
  intervalo_horas   numeric(10,1) check (intervalo_horas is null or intervalo_horas > 0),
  intervalo_dias    integer check (intervalo_dias is null or intervalo_dias > 0),
  aviso_km          integer not null default 1000,
  aviso_horas       numeric(10,1) not null default 50,
  aviso_dias        integer not null default 15,
  ultima_data       date,
  ultimo_km         bigint,
  ultimo_horimetro  numeric(12,1),
  os_aberta_id      bigint references frota_os (id) on delete set null,
  ativo             boolean not null default true,
  obs               text,
  criado_por        text not null,
  criado_em         timestamptz not null default now(),
  atualizado_em     timestamptz not null default now(),
  constraint frota_plano_algum_intervalo
    check (intervalo_km is not null or intervalo_horas is not null or intervalo_dias is not null)
);
create index if not exists frota_plano_itens_placa_idx on frota_plano_itens (placa);

-- OS preventiva gerada a partir de um item do plano.
alter table frota_os add column if not exists plano_item_id bigint references frota_plano_itens (id) on delete set null;

-- Registro de todo e-mail que a Central da Frota envia (para os indicadores).
create table if not exists frota_emails_log (
  id         bigint generated always as identity primary key,
  enviado_em timestamptz not null default now(),
  tipo       text not null,          -- compra_rua, os_aprovacao, os_pagamento, plano_alerta…
  assunto    text,
  para       text,
  ok         boolean not null,
  erro       text
);
create index if not exists frota_emails_log_em_idx on frota_emails_log (enviado_em desc);

alter table frota_plano_itens enable row level security;
alter table frota_emails_log  enable row level security;
