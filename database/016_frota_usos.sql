-- Uso dos veículos: quem pegou, quando devolveu, KM e fotos dos 4 lados.
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 015.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- O colaborador lê o QR code do veículo (o mesmo da checagem diária) para pegar
-- e para devolver. O primeiro do dia faz também a checagem completa
-- (frota_checagens), com a mesma selfie e as mesmas 4 fotos. Se alguém pega o
-- veículo e a pessoa anterior não devolveu, o uso anterior fecha sozinho e fica
-- como "nao_devolvido" para o setor de frota ver.

create table if not exists frota_usos (
  id                 bigint generated always as identity primary key,
  placa              text not null,
  situacao           text not null default 'aberto' check (situacao in ('aberto', 'devolvido', 'nao_devolvido')),
  matricula          text not null,
  foto_operador      text,
  foto_operador_tipo text,
  retirado_em        timestamptz not null default now(),
  km_inicial         integer not null,
  -- [{ "lado": "frente", "foto": "caminho no bucket", "foto_tipo": "image/jpeg" }]
  fotos_inicio       jsonb not null default '[]'::jsonb,
  obs_inicio         text,
  checagem_id        bigint references frota_checagens (id) on delete set null,
  devolvido_em       timestamptz,
  devolvido_por      text,      -- matrícula de quem devolveu
  km_final           integer,
  fotos_fim          jsonb not null default '[]'::jsonb,
  obs_fim            text,
  proximo_uso_id     bigint references frota_usos (id) on delete set null, -- quem pegou sem o anterior devolver
  aviso_visto_por    text,
  aviso_visto_em     timestamptz
);
-- Um veículo só pode estar com uma pessoa por vez.
create unique index if not exists frota_usos_aberto_idx on frota_usos (placa) where situacao = 'aberto';
create index if not exists frota_usos_placa_idx on frota_usos (placa, retirado_em desc);
create index if not exists frota_usos_retirado_idx on frota_usos (retirado_em desc);
create index if not exists frota_usos_aviso_idx on frota_usos (devolvido_em) where situacao = 'nao_devolvido' and aviso_visto_em is null;

alter table frota_usos enable row level security;

-- Pegar o veículo, tudo ou nada: fecha o uso esquecido, grava a checagem do dia
-- (quando veio junto), abre o uso novo e registra o KM no plano de manutenção.
create or replace function frota_uso_pegar(p jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_placa text := p->>'placa';
  v_ant   frota_usos;
  v_chk   bigint;
  v_id    bigint;
begin
  perform pg_advisory_xact_lock(hashtext('frota_usos:' || v_placa));
  select * into v_ant from frota_usos where placa = v_placa and situacao = 'aberto';
  -- Envio repetido (internet ruim): a mesma pessoa já está com o veículo.
  if v_ant.id is not null and ltrim(upper(v_ant.matricula), '0') = ltrim(upper(p->>'matricula'), '0') then
    return jsonb_build_object('id', v_ant.id, 'ja_estava', true);
  end if;
  -- Outra pessoa pegou enquanto esta tirava as fotos: não fecha um uso que ela não viu.
  if v_ant.id is distinct from (p->>'uso_visto')::bigint then
    return jsonb_build_object('id', null, 'mudou', true);
  end if;
  if v_ant.id is not null then
    update frota_usos set situacao = 'nao_devolvido', devolvido_em = now(), km_final = (p->>'km')::int
     where id = v_ant.id;
  end if;
  if jsonb_typeof(p->'checagem') = 'object' then
    insert into frota_checagens (placa, data, km, categoria, operador, matricula, foto_operador, foto_operador_tipo,
                                 fotos_lados, itens, problemas, obs, situacao)
    select v_placa, (p->>'data')::date, (p->>'km')::int, c->>'categoria', c->>'operador', p->>'matricula',
           p->>'foto_operador', p->>'foto_operador_tipo', p->'fotos', c->'itens', (c->>'problemas')::int, p->>'obs', c->>'situacao'
      from (select p->'checagem' as c) x
    returning id into v_chk;
  end if;
  insert into frota_usos (placa, matricula, foto_operador, foto_operador_tipo, km_inicial, fotos_inicio, obs_inicio, checagem_id)
  values (v_placa, p->>'matricula', p->>'foto_operador', p->>'foto_operador_tipo', (p->>'km')::int, p->'fotos', p->>'obs', v_chk)
  returning id into v_id;
  if v_ant.id is not null then
    update frota_usos set proximo_uso_id = v_id where id = v_ant.id;
  end if;
  insert into frota_leituras (placa, data, km, por)
  values (v_placa, (p->>'data')::date, (p->>'km')::int, 'Pegou o veículo: matrícula ' || (p->>'matricula'));
  return jsonb_build_object('id', v_id, 'fechou_anterior', v_ant.id is not null, 'checagem_id', v_chk);
end $$;

-- Devolver, também tudo ou nada: fecha o uso aberto e registra o KM.
create or replace function frota_uso_devolver(p jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('frota_usos:' || (p->>'placa')));
  update frota_usos
     set situacao = 'devolvido', devolvido_em = now(), devolvido_por = p->>'matricula',
         km_final = (p->>'km')::int, fotos_fim = p->'fotos', obs_fim = p->>'obs'
   where id = (p->>'uso_id')::bigint and placa = p->>'placa' and situacao = 'aberto'
  returning id into v_id;
  if v_id is null then return jsonb_build_object('id', null); end if;
  insert into frota_leituras (placa, data, km, por)
  values (p->>'placa', (p->>'data')::date, (p->>'km')::int, 'Devolveu o veículo: matrícula ' || (p->>'matricula'));
  return jsonb_build_object('id', v_id);
end $$;

revoke all on function frota_uso_pegar(jsonb)    from public, anon, authenticated;
revoke all on function frota_uso_devolver(jsonb) from public, anon, authenticated;
grant execute on function frota_uso_pegar(jsonb)    to service_role;
grant execute on function frota_uso_devolver(jsonb) to service_role;
