-- Los semestres existentes conservan su acceso histórico al catálogo general.
ALTER TABLE public.periodo_academico ADD COLUMN registro_semestral boolean NOT NULL DEFAULT false;

CREATE TABLE public.periodo_asignatura_registro (
  periodo_id bigint NOT NULL REFERENCES public.periodo_academico(id) ON DELETE CASCADE,
  asignatura_id bigint NOT NULL REFERENCES public.asignatura(id) ON DELETE CASCADE,
  PRIMARY KEY (periodo_id, asignatura_id)
);

CREATE TABLE public.periodo_fusion_permitida (
  periodo_id bigint NOT NULL REFERENCES public.periodo_academico(id) ON DELETE CASCADE,
  escuela text NOT NULL,
  combinacion text NOT NULL,
  PRIMARY KEY (periodo_id, escuela, combinacion)
);
