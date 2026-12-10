ALTER TABLE public.docente_periodo
  DROP CONSTRAINT docente_periodo_jornada_por_tipo_check,
  ADD CONSTRAINT docente_periodo_jornada_por_tipo_check CHECK (
    tipo = 'CONTRATADO'
    OR (tipo = 'EXTERNO' AND jornada_semanal IS NULL)
    OR (tipo IN ('NOMBRADO','JP') AND jornada_semanal IS NOT NULL)
  );
