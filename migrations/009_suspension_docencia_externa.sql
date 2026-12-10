ALTER TABLE public.docente_periodo
  ADD COLUMN suspendido boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT docente_periodo_suspension_externa_check CHECK (NOT suspendido OR tipo='EXTERNO');
