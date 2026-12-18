-- Checagem diária das máquinas feita pelo operador no celular.
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 010.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- Cada máquina tem um QR code colado na cabine. O QR leva a um endereço com
-- um código secreto da máquina (frota_checagem_qr.token): o operador abre no
-- celular, informa nome, horímetro e marca cada item como OK ou Problema
-- (com foto). Não precisa de login. O setor de frota vê tudo na Central
-- (quem fez, a hora, as fotos, as máquinas sem checagem) e pode abrir uma OS
-- corretiva a partir de um problema.

create table if not exists frota_checagem_qr (
  placa      text primary key,
  token      text not null unique,
  ativo      boolean not null default true,
  criado_por text,
  criado_em  timestamptz not null default now()
);

create table if not exists frota_checagens (
  id          bigint generated always as identity primary key,
  placa       text not null,
  data        date not null,
  horimetro   numeric,
  operador    text not null,
  -- [{ "item": "...", "ok": true | false, "obs": "...", "foto": "caminho no bucket", "foto_tipo": "image/jpeg" }]
  itens       jsonb not null default '[]'::jsonb,
  problemas   integer not null default 0,
  obs         text,
  situacao    text not null default 'ok' check (situacao in ('ok', 'problema', 'tratado')),
  tratado_por text,
  tratado_em  timestamptz,
  tratado_obs text,
  os_id       bigint references frota_os (id) on delete set null,
  feito_em    timestamptz not null default now()
);
create index if not exists frota_checagens_data_idx on frota_checagens (data, placa);
create index if not exists frota_checagens_placa_idx on frota_checagens (placa, data);

alter table frota_checagem_qr enable row level security;
alter table frota_checagens enable row level security;
