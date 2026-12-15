-- Peças e serviços comprados na rua (lançados pelos colaboradores de campo).
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- Objetivo: toda compra feita fora (peça, serviço, borracharia etc.) fica
-- registrada com placa, KM, fornecedor, valor e foto da nota assim que
-- acontece, para o setor de frota conferir e o financeiro não ser pego de
-- surpresa por conta desconhecida.

create table if not exists frota_compras_rua (
  id               bigint generated always as identity primary key,
  criado_em        timestamptz not null default now(),
  criado_por_email text not null,
  criado_por_nome  text,

  -- O que o colaborador informa
  data_compra      date not null,
  placa            text not null,
  categoria        text not null,
  km               bigint,
  fornecedor       text not null,
  cidade           text,
  descricao        text not null,            -- o que foi comprado / feito
  valor            numeric(14,2) not null check (valor >= 0),
  forma_pagamento  text not null,
  numero_nota      text,
  foto_path        text,                     -- caminho no bucket frota-notas
  foto_tipo        text,                     -- image/jpeg, application/pdf…

  -- Conferência pelo setor de frota
  status           text not null default 'a_conferir'
                   check (status in ('a_conferir', 'conferido', 'recusado')),
  conferido_por    text,
  conferido_em     timestamptz,
  obs_conferencia  text,
  os_numero        text                      -- ligação futura com a OS
);

create index if not exists frota_compras_rua_status_idx on frota_compras_rua (status);
create index if not exists frota_compras_rua_placa_idx  on frota_compras_rua (placa);
create index if not exists frota_compras_rua_data_idx   on frota_compras_rua (data_compra desc);

-- RLS ligado sem política pública: só o servidor (chave de serviço) acessa.
alter table frota_compras_rua enable row level security;

-- Pasta privada para as fotos/PDF das notas (até 10 MB por arquivo).
insert into storage.buckets (id, name, public, file_size_limit)
values ('frota-notas', 'frota-notas', false, 10485760)
on conflict (id) do nothing;
