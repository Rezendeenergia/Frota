-- Plano de manutenção por TIPO de veículo (modelos), leituras de horímetro/KM
-- informadas na tela e média de uso por dia de cada veículo.
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 007.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- Modelo de plano = lista de serviços de um tipo de máquina/veículo (ex.:
-- Escavadeira CAT 320). "Aplicar a veículos" cria os itens do plano
-- (frota_plano_itens) para cada placa escolhida. Itens do tipo "diaria"
-- (checagem de 10 h) e "condicao" (verificar quando necessário) ficam só no
-- modelo, como checklist, e não entram no calendário.

create table if not exists frota_plano_modelos (
  id            bigint generated always as identity primary key,
  nome          text not null unique,
  tipo_veiculo  text,                         -- igual a vehicles.type (TRATOR, CAMINHÃO, OUTRO…)
  medida        text not null default 'horas' check (medida in ('horas', 'km', 'dias')),
  obs           text,
  ativo         boolean not null default true,
  criado_por    text not null,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table if not exists frota_plano_modelo_itens (
  id              bigint generated always as identity primary key,
  modelo_id       bigint not null references frota_plano_modelos (id) on delete cascade,
  servico         text not null,
  grupo           text,                       -- ex.: "Cada 500 horas"
  tipo            text not null default 'preventiva' check (tipo in ('preventiva', 'diaria', 'condicao')),
  intervalo_km    integer check (intervalo_km is null or intervalo_km > 0),
  intervalo_horas numeric(10,1) check (intervalo_horas is null or intervalo_horas > 0),
  intervalo_dias  integer check (intervalo_dias is null or intervalo_dias > 0),
  unico           boolean not null default false,   -- só uma vez (ex.: primeiras 50 h)
  ordem           integer not null default 0
);
create index if not exists frota_plano_modelo_itens_modelo_idx on frota_plano_modelo_itens (modelo_id, ordem);

-- Itens do plano criados a partir de um modelo.
alter table frota_plano_itens add column if not exists modelo_id      bigint references frota_plano_modelos (id) on delete set null;
alter table frota_plano_itens add column if not exists modelo_item_id bigint references frota_plano_modelo_itens (id) on delete set null;
alter table frota_plano_itens add column if not exists unico          boolean not null default false;

-- Leituras de horímetro/KM informadas na tela (além das do abastecimento).
create table if not exists frota_leituras (
  id        bigint generated always as identity primary key,
  placa     text not null,
  data      date not null,
  km        bigint check (km is null or km >= 0),
  horimetro numeric(12,1) check (horimetro is null or horimetro >= 0),
  por       text not null,
  criado_em timestamptz not null default now(),
  constraint frota_leituras_algum_valor check (km is not null or horimetro is not null)
);
create index if not exists frota_leituras_placa_idx on frota_leituras (placa, data desc);

-- Média de uso por dia informada para o veículo (vale mais que a calculada).
create table if not exists frota_veiculo_uso (
  placa          text primary key,
  horas_dia      numeric(6,1) check (horas_dia is null or horas_dia > 0),
  km_dia         numeric(8,1) check (km_dia is null or km_dia > 0),
  atualizado_por text not null,
  atualizado_em  timestamptz not null default now()
);

alter table frota_plano_modelos      enable row level security;
alter table frota_plano_modelo_itens enable row level security;
alter table frota_leituras           enable row level security;
alter table frota_veiculo_uso        enable row level security;

-- Modelo inicial: Escavadeira CAT 320 (PCs), da planilha "Plano de Manutenção 320".
insert into frota_plano_modelos (nome, tipo_veiculo, medida, obs, criado_por)
values ('Escavadeira CAT 320 (PC)', 'OUTRO', 'horas', 'Plano do fabricante, intervalo 320 (M0083583-20).', 'sistema')
on conflict (nome) do nothing;

insert into frota_plano_modelo_itens (modelo_id, servico, grupo, tipo, intervalo_horas, intervalo_dias, unico, ordem)
select m.id, v.servico, v.grupo, v.tipo, v.horas, v.dias, v.unico, v.ordem
from frota_plano_modelos m
cross join (values
  ('Alarme de Percurso - Testar', 'Cada 10 horas', 'diaria', 10, null, false, 10),
  ('Nível do Líquido Arrefecedor do Sistema de Arrefecimento - Verificar', 'Cada 10 horas', 'diaria', 10, null, false, 20),
  ('Nível de Óleo do Motor - Verificar', 'Cada 10 horas', 'diaria', 10, null, false, 30),
  ('Separador de Água do Sistema de Combustível - Drenar', 'Cada 10 horas', 'diaria', 10, null, false, 40),
  ('Água e Sedimentos do Tanque de Combustível - Drenar', 'Cada 10 horas', 'diaria', 10, null, false, 50),
  ('Indicadores e Medidores - Testar', 'Cada 10 horas', 'diaria', 10, null, false, 60),
  ('Cinto de Segurança - Inspecionar', 'Cada 10 horas', 'diaria', 10, null, false, 70),
  ('Regulagem da Esteira - Inspecionar', 'Cada 10 horas', 'diaria', 10, null, false, 80),
  ('Material Rodante - Verificar', 'Cada 10 horas', 'diaria', 10, null, false, 90),
  ('Articulação da Lança e do Braço - Lubrificar (primeiras 50h)', 'Primeiras 50 horas (único)', 'preventiva', 50, null, true, 100),
  ('Articulação da Caçamba - Lubrificar (primeiras 50h)', 'Primeiras 50 horas (único)', 'preventiva', 50, null, true, 110),
  ('Articulação da Caçamba - Lubrificar', 'Cada 100 horas', 'preventiva', 100, null, false, 120),
  ('Filtro de Óleo (Martelo Hidráulico) - Substituir', 'Cada 100 horas', 'preventiva', 100, null, false, 130),
  ('Amostra de Líquido Arrefecedor do Sistema de Arrefecimento - Obter (primeiras 500h)', 'Primeiras 500 horas (único)', 'preventiva', 500, null, true, 140),
  ('Filtro e Óleo do Motor - Trocar (primeiras 500h)', 'Primeiras 500 horas (único)', 'preventiva', 500, null, true, 150),
  ('Óleo do Comando Final - Trocar (primeiras 500h)', 'Primeiras 500 horas (único)', 'preventiva', 500, null, true, 160),
  ('Óleo do Comando de Oscilação - Trocar (primeiras 500h)', 'Primeiras 500 horas (único)', 'preventiva', 500, null, true, 170),
  ('Articulação da Lança e do Braço - Lubrificar', 'Cada 500 horas', 'preventiva', 500, null, false, 180),
  ('Lança, Braço e Armação - Inspecionar', 'Cada 500 horas', 'preventiva', 500, null, false, 190),
  ('Amostra de Óleo do Motor - Obter', 'Cada 500 horas', 'preventiva', 500, null, false, 200),
  ('Nível de Óleo do Comando Final - Verificar', 'Cada 500 horas', 'preventiva', 500, null, false, 210),
  ('Amostra de Óleo do Comando Final - Obter', 'Cada 500 horas', 'preventiva', 500, null, false, 220),
  ('Amostra de Fluido do Sistema Hidráulico - Obter', 'Cada 500 horas', 'preventiva', 500, null, false, 230),
  ('Rolamento de Oscilação - Lubrificar', 'Cada 500 horas', 'preventiva', 500, null, false, 250),
  ('Nível de Óleo do Comando de Oscilação - Verificar', 'Cada 500 horas', 'preventiva', 500, null, false, 260),
  ('Amostra de Óleo do Comando de Oscilação - Obter', 'Cada 500 horas', 'preventiva', 500, null, false, 270),
  ('Bateria - Limpar', 'Cada 1000 horas', 'preventiva', 1000, null, false, 280),
  ('Fixação da Bateria - Apertar', 'Cada 1000 horas', 'preventiva', 1000, null, false, 290),
  ('Bateria ou Cabo da Bateria - Inspecionar/Substituir', 'Cada 1000 horas', 'preventiva', 1000, null, false, 300),
  ('Correia - Inspecionar/Ajustar/Substituir', 'Cada 1000 horas', 'preventiva', 1000, null, false, 310),
  ('Filtro e Óleo do Motor - Trocar', 'Cada 1000 horas', 'preventiva', 1000, null, false, 320),
  ('Folga das Válvulas do Motor - Verificar', 'Cada 1000 horas', 'preventiva', 1000, null, false, 330),
  ('Elemento Filtrante Primário do Sistema de Combustível (Separador de Água) - Substituir', 'Cada 1000 horas', 'preventiva', 1000, null, false, 340),
  ('Filtro Secundário do Sistema de Combustível - Substituir', 'Cada 1000 horas', 'preventiva', 1000, null, false, 350),
  ('Óleo do Comando de Oscilação - Trocar', 'Cada 1000 horas', 'preventiva', 1000, null, false, 360),
  ('Amostra de Líquido Arrefecedor do Sistema de Arrefecimento - Obter', 'Cada 2000 horas', 'preventiva', 2000, null, false, 370),
  ('Óleo do Comando Final - Trocar', 'Cada 2000 horas', 'preventiva', 2000, null, false, 380),
  ('Filtro da Tampa do Tanque de Combustível - Trocar', 'Cada 2000 horas', 'preventiva', 2000, null, false, 390),
  ('Engrenagem de Oscilação - Lubrificar', 'Cada 2000 horas', 'preventiva', 2000, null, false, 400),
  ('Filtro de Óleo do Sistema Hidráulico (Retorno) - Substituir', 'Cada 3000 horas', 'preventiva', 3000, null, false, 410),
  ('Secador do Receptor (Refrigerante) - Substituir', 'Cada 5000 horas', 'preventiva', 5000, null, false, 420),
  ('Prolongador do Líquido Arrefecedor (ELC) do Sistema de Arrefecimento - Adicionar', 'Cada 6000 horas ou 3 anos', 'preventiva', 6000, 1095, false, 430),
  ('Fluido do Sistema Hidráulico - Trocar', 'Cada 6000 horas ou 3 anos', 'preventiva', 6000, 1095, false, 440),
  ('Líquido Arrefecedor (ELC) do Sistema de Arrefecimento - Trocar', 'Cada 12000 horas ou 6 anos', 'preventiva', 12000, 2190, false, 450),
  ('Cinto de Segurança - Substituir', 'Cada 3 anos (calendário)', 'preventiva', null, 1095, false, 460),
  ('Filtro do Ar-condicionado/Aquecedor da Cabine (Recirculação) - Inspecionar/Substituir', 'Quando necessário', 'condicao', null, null, false, 470),
  ('Nível do Eletrólito da Bateria - Verificar', 'Quando necessário', 'condicao', null, null, false, 480),
  ('Bateria ou Cabo da Bateria - Inspecionar/Substituir', 'Quando necessário', 'condicao', null, null, false, 490),
  ('Olhal de Levantamento da Caçamba - Inspecionar', 'Quando necessário', 'condicao', null, null, false, 500),
  ('Articulação da Cabine - Inspecionar/Ajustar', 'Quando necessário', 'condicao', null, null, false, 510),
  ('Pontas da Caçamba - Inspecionar/Substituir', 'Quando necessário', 'condicao', null, null, false, 520),
  ('Filtro de Ar da Cabine (Ar Fresco) - Limpar/Substituir', 'Quando necessário', 'condicao', null, null, false, 530),
  ('Condensador (Refrigerante) - Limpar', 'Quando necessário', 'condicao', null, null, false, 540),
  ('Elemento do Filtro de Ar Primário e/ou Secundário do Motor - Substituir', 'Quando necessário', 'condicao', null, null, false, 550),
  ('Cilindro de Auxílio de Partida a Éter - Substituir', 'Quando necessário', 'condicao', null, null, false, 560),
  ('Decalque (Identificação do Produto) - Limpar', 'Quando necessário', 'condicao', null, null, false, 570),
  ('Sistema de Combustível - Escorvar', 'Quando necessário', 'condicao', null, null, false, 580),
  ('Tela Filtrante do Tanque de Combustível - Limpar', 'Quando necessário', 'condicao', null, null, false, 590),
  ('Fusíveis - Substituir', 'Quando necessário', 'condicao', null, null, false, 600),
  ('Câmera - Limpar', 'Quando necessário', 'condicao', null, null, false, 610),
  ('Lâmpada de Diodo Emissor de Luz (LED) - Substituir', 'Quando necessário', 'condicao', null, null, false, 620),
  ('Filtro de Óleo - Inspecionar', 'Quando necessário', 'condicao', null, null, false, 630),
  ('Colmeias do Radiador, do Pós-arrefecedor e do Arrefecedor de Óleo - Limpar', 'Quando necessário', 'condicao', null, null, false, 640),
  ('Estrutura Protetora contra Acidentes de Capotagem (ROPS) - Inspecionar', 'Quando necessário', 'condicao', null, null, false, 650),
  ('Regulagem da Esteira - Ajustar', 'Quando necessário', 'condicao', null, null, false, 660),
  ('Reservatório do Lavador de Vidro - Abastecer', 'Quando necessário', 'condicao', null, null, false, 670),
  ('Limpador de Vidro - Inspecionar/Substituir', 'Quando necessário', 'condicao', null, null, false, 680),
  ('Vidros - Limpar', 'Quando necessário', 'condicao', null, null, false, 690)
) as v (servico, grupo, tipo, horas, dias, unico, ordem)
where m.nome = 'Escavadeira CAT 320 (PC)'
  and not exists (select 1 from frota_plano_modelo_itens i where i.modelo_id = m.id);
