-- Checagem diária também para caminhões, caminhonetes e carros.
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 012.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- Máquina informa o horímetro; caminhão e carro informam o KM e tiram 4 fotos
-- obrigatórias, uma de cada lado do veículo (frente, traseira, esquerda,
-- direita). As fotos ficam no bucket frota-notas (checagem/...).

alter table frota_checagens add column if not exists km integer;
alter table frota_checagens add column if not exists categoria text;   -- maquina | caminhao | leve
-- [{ "lado": "frente", "foto": "caminho no bucket", "foto_tipo": "image/jpeg" }]
alter table frota_checagens add column if not exists fotos_lados jsonb not null default '[]'::jsonb;
