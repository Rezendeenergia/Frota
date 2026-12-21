-- Checagem diária: matrícula e foto do colaborador que fez a checagem.
-- Projeto Supabase: Abast (horvznvaytzhwrmwjwxv).
-- Executar no SQL Editor do Supabase, depois do 011.
-- Idempotente: pode rodar de novo sem efeitos colaterais.
--
-- O colaborador de campo não tem e-mail corporativo nem login: a checagem
-- continua só pelo QR code da máquina, e quem fez fica identificado pela
-- matrícula e por uma foto tirada na hora (selfie), guardada no bucket
-- privado frota-notas. A coluna operador passa a guardar "Matrícula <n>".

alter table frota_checagens add column if not exists matricula text;
alter table frota_checagens add column if not exists foto_operador text;
alter table frota_checagens add column if not exists foto_operador_tipo text;
create index if not exists frota_checagens_matricula_idx on frota_checagens (matricula, data);
