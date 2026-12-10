ALTER TABLE public.docente_periodo
  DROP CONSTRAINT docente_periodo_ambas_carreras_check,
  ADD CONSTRAINT docente_periodo_ambas_carreras_check
    CHECK (NOT ambas_carreras OR carrera_referencia_id IS NULL);
