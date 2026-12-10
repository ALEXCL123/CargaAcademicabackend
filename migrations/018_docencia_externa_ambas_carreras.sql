ALTER TABLE public.docente_periodo
  ADD COLUMN ambas_carreras boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT docente_periodo_ambas_carreras_check
    CHECK (NOT ambas_carreras OR (tipo='EXTERNO' AND carrera_referencia_id IS NULL));
