-- The session identifies the specific imported block, including its room and time.
CREATE TABLE public.horario_cruce_aula_autorizado (
  sesion_id bigint PRIMARY KEY REFERENCES public.sesion_horario(id) ON DELETE CASCADE,
  periodo_id bigint NOT NULL REFERENCES public.periodo_academico(id) ON DELETE CASCADE,
  carrera_id bigint NOT NULL REFERENCES public.carrera(id)
);
CREATE INDEX horario_cruce_aula_autorizado_periodo_idx ON public.horario_cruce_aula_autorizado(periodo_id);
