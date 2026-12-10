ALTER TABLE public.periodo_academico ADD COLUMN horario_estado text NOT NULL DEFAULT 'BORRADOR'
  CHECK (horario_estado IN ('BORRADOR','FINALIZADO'));
CREATE TABLE public.horario_importacion (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 periodo_id bigint NOT NULL REFERENCES public.periodo_academico(id),
 nombre_archivo text NOT NULL, sha256 text NOT NULL, documento bytea NOT NULL,
 original jsonb NOT NULL, resoluciones jsonb NOT NULL DEFAULT '{}', confirmado boolean NOT NULL DEFAULT false,
 creado timestamptz NOT NULL DEFAULT now(), UNIQUE(periodo_id,sha256), UNIQUE(id,periodo_id)
);
CREATE TABLE public.horario_materia (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 importacion_id bigint NOT NULL,periodo_id bigint NOT NULL,
 clave text NOT NULL, tipo text NOT NULL CHECK(tipo IN ('CLASE','TUTORIA')),
 estado text NOT NULL CHECK(estado IN ('FIJO','PENDIENTE','ASIGNADO','BLOQUEADO')),
 docente_id bigint REFERENCES public.docente(id),
 grupo_id bigint NOT NULL, modalidad text NOT NULL DEFAULT 'REGULAR' CHECK(modalidad IN ('REGULAR','FUSION','DIRIGIDO')),
 fusion_id bigint REFERENCES public.fusion(id),asignacion_id bigint REFERENCES public.asignacion_carga(id),
 origen jsonb NOT NULL,
 UNIQUE(importacion_id,clave),UNIQUE(id,periodo_id),
 FOREIGN KEY(importacion_id,periodo_id) REFERENCES public.horario_importacion(id,periodo_id),
 FOREIGN KEY(grupo_id,periodo_id) REFERENCES public.grupo_academico(id,periodo_id),
 CHECK((estado IN ('FIJO','ASIGNADO') AND docente_id IS NOT NULL) OR (estado IN ('PENDIENTE','BLOQUEADO') AND docente_id IS NULL))
);
CREATE TABLE public.horario_materia_oferta (
 materia_id bigint NOT NULL,periodo_id bigint NOT NULL,oferta_id bigint NOT NULL,
 PRIMARY KEY(materia_id,oferta_id),UNIQUE(periodo_id,oferta_id),
 FOREIGN KEY(materia_id,periodo_id) REFERENCES public.horario_materia(id,periodo_id),
 FOREIGN KEY(oferta_id,periodo_id) REFERENCES public.oferta_curso(id,periodo_id)
);
ALTER TABLE public.sesion_horario ADD COLUMN materia_importada_id bigint;
ALTER TABLE public.sesion_horario ADD CONSTRAINT sesion_materia_importada_fk
 FOREIGN KEY(materia_importada_id,periodo_id) REFERENCES public.horario_materia(id,periodo_id);
ALTER TABLE public.sesion_horario DROP CONSTRAINT sesion_horario_check;
ALTER TABLE public.sesion_horario ADD CONSTRAINT sesion_horario_check CHECK (
 (materia_importada_id IS NOT NULL AND tipo IN ('CLASE','TUTORIA')) OR
 (tipo='TUTORIA' AND asignacion_id IS NULL AND grupo_tutoria_id IS NOT NULL AND docente_id IS NULL) OR
 (tipo IN ('CLASE','ACTIVIDAD_JP') AND asignacion_id IS NOT NULL AND grupo_tutoria_id IS NULL AND docente_id IS NOT NULL)
);
CREATE UNIQUE INDEX sesion_importada_unica ON public.sesion_horario(materia_importada_id,dia,hora_inicio,hora_fin) WHERE materia_importada_id IS NOT NULL;
CREATE TABLE public.especialidad(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,nombre text NOT NULL UNIQUE);
CREATE TABLE public.docente_especialidad(docente_id bigint NOT NULL REFERENCES public.docente(id) ON DELETE CASCADE,
 especialidad_id bigint NOT NULL REFERENCES public.especialidad(id),PRIMARY KEY(docente_id,especialidad_id));
CREATE TABLE public.asignatura_especialidad(asignatura_id bigint NOT NULL REFERENCES public.asignatura(id) ON DELETE CASCADE,
 especialidad_id bigint NOT NULL REFERENCES public.especialidad(id),PRIMARY KEY(asignatura_id,especialidad_id));
