CREATE TABLE public.curso_dirigido (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  periodo_id bigint NOT NULL REFERENCES public.periodo_academico(id) ON DELETE CASCADE,
  carrera_id bigint NOT NULL REFERENCES public.carrera(id),
  asignatura_id bigint NOT NULL REFERENCES public.asignatura(id),
  docente_periodo_id bigint NOT NULL,
  horas smallint NOT NULL DEFAULT 2 CHECK (horas=2),
  FOREIGN KEY (docente_periodo_id,periodo_id)
    REFERENCES public.docente_periodo(id,periodo_id),
  UNIQUE (periodo_id,carrera_id,asignatura_id,docente_periodo_id)
);
