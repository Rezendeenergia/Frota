-- Ordens de serviço (OS) de manutenção, em etapas:
--   1. Inserção       → placa, centro de custo, KM, horímetro, oficina, tipo, descrição
--   2. Cotação        → um ou mais fornecedores com valor e orçamento anexado; aprovação escolhe um
--   3. Pedido de pagamento → forma, vencimento, nota fiscal; aviso ao financeiro
--   4. Conclusão      → data e KM de saída; entra no histórico/BI
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 003.
-- Idempotente: pode rodar de novo sem efeitos colaterais.

create sequence if not exists frota_os_seq;

create table if not exists frota_os (
  id                  bigint generated always as identity primary key,
  numero              text not null unique
                      default ('OS-' || to_char(now() at time zone 'America/Santarem', 'YYYY') || '-'
                               || lpad(nextval('frota_os_seq')::text, 4, '0')),
  criado_em           timestamptz not null default now(),
  criado_por          text not null,
  atualizado_em       timestamptz not null default now(),

  -- Etapa 1: inserção
  placa               text not null,
  centro_custo        text,
  km                  bigint,
  horimetro           numeric(12,1),
  oficina             text,
  tipo                text not null check (tipo in ('corretiva', 'preventiva', 'preditiva')),
  descricao           text not null,
  data_entrada        date not null,

  -- Etapa em que a OS está
  status              text not null default 'cotacao'
                      check (status in ('cotacao', 'pagamento', 'execucao', 'concluida', 'cancelada')),

  -- Etapa 2: aprovação da cotação
  cotacao_aprovada_id bigint,
  fornecedor          text,
  valor_aprovado      numeric(14,2),
  aprovado_por        text,
  aprovado_em         timestamptz,

  -- Etapa 3: pedido de pagamento
  forma_pagamento     text,
  vencimento          date,
  numero_nf           text,
  nf_path             text,
  nf_tipo             text,
  pagamento_por       text,
  pagamento_em        timestamptz,

  -- Etapa 4: conclusão
  data_conclusao      date,
  km_saida            bigint,
  obs_conclusao       text,
  concluido_por       text,

  -- Cancelamento
  motivo_cancelamento text,
  cancelado_por       text,
  cancelado_em        timestamptz
);

create index if not exists frota_os_placa_idx  on frota_os (placa);
create index if not exists frota_os_status_idx on frota_os (status);
create index if not exists frota_os_data_idx   on frota_os (data_entrada desc);

create table if not exists frota_os_cotacoes (
  id          bigint generated always as identity primary key,
  os_id       bigint not null references frota_os (id) on delete cascade,
  fornecedor  text not null,
  valor       numeric(14,2) not null check (valor >= 0),
  prazo_dias  integer,
  obs         text,
  anexo_path  text,
  anexo_tipo  text,
  criado_por  text not null,
  criado_em   timestamptz not null default now()
);
create index if not exists frota_os_cotacoes_os_idx on frota_os_cotacoes (os_id);

-- Linha do tempo de cada OS (quem mudou de etapa, quando e por quê).
create table if not exists frota_os_historico (
  id      bigint generated always as identity primary key,
  os_id   bigint not null references frota_os (id) on delete cascade,
  em      timestamptz not null default now(),
  por     text not null,
  acao    text not null,
  detalhe text
);
create index if not exists frota_os_historico_os_idx on frota_os_historico (os_id);

-- Compra da rua ligada a uma OS (opcional).
alter table frota_compras_rua add column if not exists os_id bigint references frota_os (id) on delete set null;

-- RLS ligado sem política pública: só o servidor (chave de serviço) acessa.
alter table frota_os           enable row level security;
alter table frota_os_cotacoes  enable row level security;
alter table frota_os_historico enable row level security;

-- Anexos (orçamentos e notas fiscais) ficam no bucket frota-notas, pasta os/ (criado no 003).
