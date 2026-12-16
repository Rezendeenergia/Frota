-- =====================================================================
-- 007 — Cadastro complementar da frota (documentos, CRLV, valor, localidade)
-- =====================================================================
-- Roda no Supabase ABAST (horvznvaytzhwrmwjwxv), depois do 006.
--
-- O cadastro principal continua sendo a tabela "vehicles" do sistema de
-- abastecimento. Aqui ficam só as informações que ele não tem:
--   * frota_veiculos: documentos (RENAVAM, chassi, CRLV, licenciamento),
--     valor NF/FIPE, localidade atual e observações. Uma linha por código
--     (placa sem traço, ou código do equipamento quando não tem placa).
--   * frota_localidades_hist: cada mudança de localidade, com quem e quando.
--   * bucket privado "frota-docs": PDFs dos CRLVs.
--
-- RLS ligado sem políticas: só o servidor da Central (chave de serviço)
-- lê e grava. Pode rodar mais de uma vez sem problema.
-- =====================================================================

create table if not exists frota_veiculos (
  codigo               text primary key,          -- placa limpa (ex.: ABC1D23) ou código (ex.: BARCO01)
  equipamento          text,                      -- código interno (CM01, PL05…)
  placa                text,
  categoria            text,                      -- caminhão, 4x4, embarcação… (quando não está no Abast)
  descricao            text,                      -- marca/modelo quando não está no Abast
  propriedade          text check (propriedade in ('PRÓPRIO', 'LOCADO')),
  renavam              text,
  chassi               text,
  ano_fabricacao       integer,
  ano_modelo           integer,
  uf                   text,
  nome_crlv            text,                      -- em nome de quem está o CRLV
  situacao_doc         text,                      -- ex.: "Em transferência"
  crlv_conferido       boolean not null default false,
  crlv_exercicio       integer,                   -- ano do último licenciamento pago
  crlv_emissao         date,
  licenciamento_vence  date,                      -- próximo vencimento do licenciamento
  crlv_path            text,                      -- arquivo no bucket frota-docs
  valor_nf_fipe        numeric(14,2),
  localidade           text,
  localidade_em        timestamptz,
  localidade_por       text,
  obs                  text,
  origem               text,                      -- de onde veio a informação (importação, tela…)
  criado_em            timestamptz not null default now(),
  atualizado_em        timestamptz not null default now(),
  atualizado_por       text
);

create index if not exists frota_veiculos_placa_idx on frota_veiculos (placa);
create index if not exists frota_veiculos_lic_idx on frota_veiculos (licenciamento_vence);

create table if not exists frota_localidades_hist (
  id         bigint generated always as identity primary key,
  codigo     text not null references frota_veiculos (codigo) on delete cascade,
  localidade text not null,
  em         timestamptz not null default now(),
  por        text not null,
  obs        text
);
create index if not exists frota_localidades_hist_codigo_idx on frota_localidades_hist (codigo, em desc);

alter table frota_veiculos enable row level security;
alter table frota_localidades_hist enable row level security;

-- Pasta privada dos CRLVs (só PDF/imagem, até 10 MB cada).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('frota-docs', 'frota-docs', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Conferência:
-- select count(*) from frota_veiculos;
-- select id, public from storage.buckets where id = 'frota-docs';
