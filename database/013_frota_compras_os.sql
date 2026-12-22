-- Compras da OS, da abertura ao pagamento:
--   • obras (lista oficial) e rateio da OS por obra, no lugar do centro de custo
--   • pedido de compra com número único de 9 dígitos (OS e compras da rua)
--   • quantas cotações cada faixa de valor exige (frota_config, editável na tela)
--   • cadastro de fornecedores e peças, alimentado sozinho pelas cotações
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 012 e ANTES de publicar o código.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
-- Só acrescenta: nada é apagado e frota_os.centro_custo continua como está.

-- Chave de comparação de nomes: "Japurá Pneus." = "JAPURA  PNEUS".
create or replace function frota_chave(t text) returns text
language sql immutable parallel safe
set search_path = ''
as $$
  select btrim(regexp_replace(upper(translate(coalesce(t, ''),
    'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
    'aaaaaeeeeiiiiooooouuuucnAAAAAEEEEIIIIOOOOOUUUUCN')), '[^A-Z0-9]+', ' ', 'g'))
$$;

-- ---------------- Obras ----------------
create table if not exists frota_obras (
  numero         text primary key check (numero ~ '^[0-9]{6,12}$'),
  descricao      text,
  municipio      text,
  tipo           text,
  situacao       text,                          -- como veio da planilha (ex.: 03-Em Andamento)
  ativa          boolean not null default true, -- só as ativas aparecem ao abrir a OS
  atualizado_por text,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);

-- ---------------- Fornecedores e peças ----------------
create table if not exists frota_fornecedores (
  id                   bigint generated always as identity primary key,
  nome                 text not null,
  chave                text generated always as (frota_chave(nome)) stored unique check (chave <> ''),
  cnpj                 text,
  telefone             text,
  email                text,
  cidade               text,
  forma_pagamento      text,
  dados_pagamento      text,                    -- chave Pix, banco/agência/conta…
  prazo_pagamento_dias integer check (prazo_pagamento_dias between 0 and 365),
  pagamento_alterado_por text,                  -- última mudança nos dados de pagamento
  pagamento_alterado_em  timestamptz,
  obs                  text,
  ativo                boolean not null default true,
  criado_por           text,
  criado_em            timestamptz not null default now(),
  atualizado_por       text,
  atualizado_em        timestamptz not null default now()
);

create table if not exists frota_pecas (
  id             bigint generated always as identity primary key,
  nome           text not null,
  chave          text generated always as (frota_chave(nome)) stored unique check (chave <> ''),
  unidade        text,
  obs            text,
  ativo          boolean not null default true,
  criado_por     text,
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);

-- O que cada fornecedor costuma vender e o último preço cotado.
create table if not exists frota_fornecedor_pecas (
  fornecedor_id bigint not null references frota_fornecedores (id) on delete cascade,
  peca_id       bigint not null references frota_pecas (id) on delete cascade,
  ultimo_preco  numeric(14,2),
  ultimo_em     timestamptz,
  ultima_os_id  bigint references frota_os (id) on delete set null,
  primary key (fornecedor_id, peca_id)
);
create index if not exists frota_fornecedor_pecas_peca_idx on frota_fornecedor_pecas (peca_id);

-- ---------------- Regras ajustáveis na tela ----------------
create table if not exists frota_config (
  chave          text primary key,
  valor          jsonb not null,
  atualizado_por text,
  atualizado_em  timestamptz not null default now()
);
insert into frota_config (chave, valor) values
  ('cotacoes_minimas', '[{"ate":200,"minimo":1},{"ate":500,"minimo":2},{"ate":null,"minimo":3}]')
on conflict (chave) do nothing;

-- ---------------- Pedido de compra: 9 dígitos ----------------
-- Começa em 100000001 para não se confundir com número de obra (430…, 440…).
-- A mesma sequência serve à OS e à compra da rua: o número nunca se repete.
create sequence if not exists frota_pedido_seq start 100000001 minvalue 100000001 maxvalue 999999999;

alter table frota_os          add column if not exists pedido_numero bigint not null default nextval('frota_pedido_seq');
alter table frota_compras_rua add column if not exists pedido_numero bigint not null default nextval('frota_pedido_seq');
create unique index if not exists frota_os_pedido_idx          on frota_os (pedido_numero);
create unique index if not exists frota_compras_rua_pedido_idx on frota_compras_rua (pedido_numero);

-- ---------------- OS: obras, peças pedidas e fornecedor do cadastro ----------------
alter table frota_os add column if not exists obras         jsonb;   -- [{"numero":"440…","percentual":60}, …] soma 100
alter table frota_os add column if not exists sem_obra      boolean not null default false; -- sede, diretoria…: fica no centro de custo
alter table frota_os add column if not exists pecas         jsonb;   -- [{"peca_id":1,"nome":"…","quantidade":2}]
alter table frota_os add column if not exists fornecedor_id bigint references frota_fornecedores (id) on delete set null;

alter table frota_os_cotacoes add column if not exists fornecedor_id bigint references frota_fornecedores (id) on delete set null;
alter table frota_os_cotacoes add column if not exists itens         jsonb; -- [{"peca_id":1,"nome":"…","quantidade":2,"valor_unitario":10.5}]

-- ---------------- Funções ----------------
-- Cadastra as peças que ainda não existem e devolve o id de cada nome, na ordem.
create or replace function frota_cadastrar_pecas(p_nomes text[], p_por text)
returns table (ordem bigint, peca_id bigint, nome text)
language plpgsql set search_path = public
as $$
begin
  insert into frota_pecas (nome, criado_por)
  select distinct on (frota_chave(n)) btrim(n), p_por from unnest(p_nomes) n where frota_chave(n) <> ''
  on conflict (chave) do nothing;
  return query
    select u.ord, p.id, p.nome from unnest(p_nomes) with ordinality u(n, ord)
    join frota_pecas p on p.chave = frota_chave(u.n) order by u.ord;
end $$;

-- Inclui a cotação e, na mesma operação, guarda o fornecedor, as peças e os preços no cadastro.
create or replace function frota_incluir_cotacao(p jsonb) returns jsonb
language plpgsql set search_path = public
as $$
declare
  v_os bigint := (p->>'os_id')::bigint;
  v_status text; v_forn frota_fornecedores; v_cot frota_os_cotacoes; v_itens jsonb;
begin
  select status into v_status from frota_os where id = v_os for update;
  if v_status is distinct from 'cotacao' then
    raise exception 'OS fora da etapa de cotação' using errcode = 'P0001';
  end if;

  insert into frota_fornecedores (nome, criado_por) values (btrim(p->>'fornecedor'), p->>'por')
  on conflict (chave) do nothing;
  select * into v_forn from frota_fornecedores where chave = frota_chave(p->>'fornecedor');

  if jsonb_array_length(coalesce(p->'itens', '[]')) > 0 then
    select jsonb_agg(jsonb_build_object('peca_id', c.peca_id, 'nome', c.nome,
             'quantidade', i.x->'quantidade', 'valor_unitario', i.x->'valor_unitario') order by i.ord)
      into v_itens
      from jsonb_array_elements(p->'itens') with ordinality i(x, ord)
      join frota_cadastrar_pecas((select array_agg(e.x->>'nome' order by e.o) from jsonb_array_elements(p->'itens') with ordinality e(x, o)), p->>'por') c
        on c.ordem = i.ord;

    insert into frota_fornecedor_pecas (fornecedor_id, peca_id, ultimo_preco, ultimo_em, ultima_os_id)
    select distinct on ((x->>'peca_id')::bigint) v_forn.id, (x->>'peca_id')::bigint, (x->>'valor_unitario')::numeric,
           case when x->>'valor_unitario' is not null then now() end, v_os
      from jsonb_array_elements(v_itens) x
    on conflict (fornecedor_id, peca_id) do update
      set ultimo_preco = coalesce(excluded.ultimo_preco, frota_fornecedor_pecas.ultimo_preco),
          ultimo_em    = coalesce(excluded.ultimo_em, frota_fornecedor_pecas.ultimo_em),
          ultima_os_id = excluded.ultima_os_id;
  end if;

  insert into frota_os_cotacoes (os_id, fornecedor_id, fornecedor, valor, prazo_dias, obs, anexo_path, anexo_tipo, itens, criado_por)
  values (v_os, v_forn.id, v_forn.nome, (p->>'valor')::numeric, (p->>'prazo_dias')::integer, p->>'obs',
          p->>'anexo_path', p->>'anexo_tipo', v_itens, p->>'por')
  returning * into v_cot;
  return to_jsonb(v_cot) - 'anexo_path';
end $$;

-- ---------------- Aproveita o que já existe ----------------
insert into frota_fornecedores (nome, criado_por)
select distinct on (frota_chave(n)) btrim(regexp_replace(n, '\s+', ' ', 'g')), 'carga inicial'
from (select fornecedor n from frota_os_cotacoes
      union all select fornecedor from frota_manut_registros
      union all select fornecedor from frota_compras_rua) x
where frota_chave(n) <> ''
order by frota_chave(n), n
on conflict (chave) do nothing;

insert into frota_pecas (nome, criado_por)
select distinct on (frota_chave(item)) left(btrim(item), 150), 'carga inicial'
from frota_manut_registros where frota_chave(item) <> ''
order by frota_chave(item), item
on conflict (chave) do nothing;

insert into frota_fornecedor_pecas (fornecedor_id, peca_id)
select distinct f.id, p.id
from frota_manut_registros m
join frota_fornecedores f on f.chave = frota_chave(m.fornecedor)
join frota_pecas p on p.chave = frota_chave(m.item)
on conflict do nothing;

update frota_os_cotacoes c set fornecedor_id = f.id
from frota_fornecedores f where c.fornecedor_id is null and f.chave = frota_chave(c.fornecedor);
update frota_os o set fornecedor_id = f.id
from frota_fornecedores f where o.fornecedor_id is null and o.fornecedor is not null and f.chave = frota_chave(o.fornecedor);

-- ---------------- Acesso: só o servidor (chave de serviço) ----------------
alter table frota_obras            enable row level security;
alter table frota_fornecedores     enable row level security;
alter table frota_pecas            enable row level security;
alter table frota_fornecedor_pecas enable row level security;
alter table frota_config           enable row level security;
revoke all on function frota_cadastrar_pecas(text[], text) from public, anon, authenticated;
revoke all on function frota_incluir_cotacao(jsonb)        from public, anon, authenticated;
grant execute on function frota_cadastrar_pecas(text[], text) to service_role;
grant execute on function frota_incluir_cotacao(jsonb)        to service_role;

-- Faz a API enxergar as colunas e funções novas na hora.
notify pgrst, 'reload schema';
