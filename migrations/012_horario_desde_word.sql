-- Entidades importadas normalizadas. Las tablas del catálogo académico y sus
-- vínculos existentes permanecen intactos y se conservan como referencias opcionales.
CREATE TABLE public.horario_asignatura_importada (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  periodo_id bigint NOT NULL REFERENCES public.periodo_academico(id),
  importacion_id bigint NOT NULL,
  carrera_id bigint NOT NULL REFERENCES public.carrera(id),
  asignatura_id bigint REFERENCES public.asignatura(id),
  codigo text,
  nombre text NOT NULL,
  ciclo smallint,
  malla_referencia text,
  creditos numeric(5,2),
  horas_teoria smallint,
  horas_practica smallint,
  horas_laboratorio smallint,
  creado timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT horario_asignatura_importada_periodo_ciclo_check
    CHECK (ciclo IS NULL OR ciclo BETWEEN 1 AND 10),
  CONSTRAINT horario_asignatura_importada_creditos_check
    CHECK (creditos IS NULL OR creditos >= 0),
  CONSTRAINT horario_asignatura_importada_horas_check
    CHECK ((horas_teoria IS NULL OR horas_teoria >= 0)
       AND (horas_practica IS NULL OR horas_practica >= 0)
       AND (horas_laboratorio IS NULL OR horas_laboratorio >= 0)),
  CONSTRAINT horario_asignatura_importada_importacion_fk
    FOREIGN KEY (importacion_id, periodo_id)
    REFERENCES public.horario_importacion(id, periodo_id),
  CONSTRAINT horario_asignatura_importada_id_periodo_key UNIQUE (id, periodo_id)
);
CREATE UNIQUE INDEX horario_asignatura_importada_codigo_uq
  ON public.horario_asignatura_importada
  (periodo_id, carrera_id, COALESCE(ciclo, 0), lower(btrim(COALESCE(malla_referencia,''))), upper(btrim(codigo)))
  WHERE codigo IS NOT NULL AND btrim(codigo) <> '';
CREATE UNIQUE INDEX horario_asignatura_importada_nombre_uq
  ON public.horario_asignatura_importada
  (periodo_id, carrera_id, COALESCE(ciclo, 0), lower(btrim(COALESCE(malla_referencia,''))), lower(btrim(nombre)))
  WHERE codigo IS NULL OR btrim(codigo) = '';

CREATE TABLE public.horario_grupo_importado (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  periodo_id bigint NOT NULL REFERENCES public.periodo_academico(id),
  importacion_id bigint NOT NULL,
  carrera_id bigint NOT NULL REFERENCES public.carrera(id),
  grupo_academico_id bigint,
  ciclo smallint,
  malla_referencia text,
  seccion text NOT NULL DEFAULT '',
  etiqueta text NOT NULL DEFAULT 'Único',
  creado timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT horario_grupo_importado_ciclo_check CHECK (ciclo IS NULL OR ciclo BETWEEN 1 AND 10),
  CONSTRAINT horario_grupo_importado_importacion_fk
    FOREIGN KEY (importacion_id, periodo_id)
    REFERENCES public.horario_importacion(id, periodo_id),
  CONSTRAINT horario_grupo_importado_catalogo_fk
    FOREIGN KEY (grupo_academico_id, periodo_id)
    REFERENCES public.grupo_academico(id, periodo_id),
  CONSTRAINT horario_grupo_importado_id_periodo_key UNIQUE (id, periodo_id)
);
CREATE UNIQUE INDEX horario_grupo_importado_natural_uq
  ON public.horario_grupo_importado
  (periodo_id, carrera_id, COALESCE(ciclo, 0), lower(btrim(COALESCE(malla_referencia,''))), lower(btrim(etiqueta)));

CREATE TABLE public.horario_materia_asignatura (
  materia_id bigint NOT NULL,
  periodo_id bigint NOT NULL,
  asignatura_importada_id bigint NOT NULL,
  orden smallint NOT NULL DEFAULT 1 CHECK (orden > 0),
  PRIMARY KEY (materia_id, asignatura_importada_id),
  CONSTRAINT horario_materia_asignatura_materia_fk
    FOREIGN KEY (materia_id, periodo_id)
    REFERENCES public.horario_materia(id, periodo_id) ON DELETE CASCADE,
  CONSTRAINT horario_materia_asignatura_asignatura_fk
    FOREIGN KEY (asignatura_importada_id, periodo_id)
    REFERENCES public.horario_asignatura_importada(id, periodo_id),
  CONSTRAINT horario_materia_asignatura_orden_uq UNIQUE (materia_id, orden)
);

CREATE TABLE public.carga_horario_generada (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  periodo_id bigint NOT NULL REFERENCES public.periodo_academico(id),
  materia_importada_id bigint NOT NULL,
  docente_periodo_id bigint NOT NULL,
  docente_id bigint NOT NULL,
  rol text NOT NULL DEFAULT 'DOCENTE' CHECK (rol='DOCENTE'),
  modalidad text NOT NULL CHECK (modalidad IN ('REGULAR','DIRIGIDO','FUSION')),
  horas_semanales numeric(5,2) NOT NULL CHECK (horas_semanales > 0),
  generado timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT carga_horario_generada_materia_uq UNIQUE (materia_importada_id),
  CONSTRAINT carga_horario_generada_materia_fk
    FOREIGN KEY (materia_importada_id, periodo_id)
    REFERENCES public.horario_materia(id, periodo_id),
  CONSTRAINT carga_horario_generada_docente_periodo_fk
    FOREIGN KEY (docente_periodo_id, periodo_id, docente_id, rol)
    REFERENCES public.docente_periodo(id, periodo_id, docente_id, rol)
);

CREATE FUNCTION public.proteger_carga_horario_generada() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE estado text;
BEGIN
  SELECT horario_estado INTO estado FROM public.periodo_academico WHERE id=COALESCE(NEW.periodo_id,OLD.periodo_id);
  IF TG_OP='INSERT' AND estado='FINALIZADO' THEN RETURN NEW; END IF;
  IF TG_OP='DELETE' AND estado<>'FINALIZADO' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'La carga generada solo se agrega desde un horario finalizado y queda protegida.'
    USING ERRCODE='55000';
END $$;
CREATE TRIGGER carga_horario_generada_protegida
BEFORE INSERT OR UPDATE OR DELETE ON public.carga_horario_generada
FOR EACH ROW EXECUTE FUNCTION public.proteger_carga_horario_generada();

ALTER TABLE public.horario_materia
  ALTER COLUMN grupo_id DROP NOT NULL,
  ADD COLUMN grupo_importado_id bigint,
  ADD COLUMN horas_academicas numeric(5,2);
ALTER TABLE public.horario_materia
  DROP CONSTRAINT IF EXISTS horario_materia_grupo_id_periodo_id_fkey;
ALTER TABLE public.horario_materia
  ADD CONSTRAINT horario_materia_grupo_id_periodo_id_fkey
    FOREIGN KEY (grupo_id, periodo_id) REFERENCES public.grupo_academico(id, periodo_id),
  ADD CONSTRAINT horario_materia_grupo_importado_fk
    FOREIGN KEY (grupo_importado_id, periodo_id)
    REFERENCES public.horario_grupo_importado(id, periodo_id),
  ADD CONSTRAINT horario_materia_un_grupo_check
    CHECK (num_nonnulls(grupo_id, grupo_importado_id) >= 1),
  ADD CONSTRAINT horario_materia_horas_academicas_check
    CHECK (horas_academicas IS NULL OR horas_academicas > 0);

ALTER TABLE public.sesion_horario ADD COLUMN aula_referencia text;
ALTER TABLE public.sesion_horario
  DROP CONSTRAINT IF EXISTS sesion_clase_con_ambiente,
  ADD CONSTRAINT sesion_clase_con_ambiente
    CHECK (materia_importada_id IS NOT NULL OR tipo <> 'CLASE' OR ambiente_id IS NOT NULL);

-- Migra las importaciones previas a las nuevas relaciones, sin borrar ni
-- modificar las ofertas, asignaciones o sesiones que ya estaban guardadas.
INSERT INTO public.horario_grupo_importado
  (periodo_id, importacion_id, carrera_id, grupo_academico_id, ciclo, malla_referencia, seccion, etiqueta)
SELECT DISTINCT m.periodo_id, m.importacion_id, c.id, g.id, g.ciclo, p.codigo, g.seccion,
       CASE WHEN upper(btrim(g.seccion)) IN ('', 'UNICO', 'ÚNICO', 'UNICA', 'ÚNICA') THEN 'Único' ELSE g.seccion END
FROM public.horario_materia m
JOIN public.grupo_academico g ON g.id=m.grupo_id AND g.periodo_id=m.periodo_id
JOIN public.plan_estudio p ON p.id=g.plan_id
JOIN public.carrera c ON c.id=p.carrera_id
ON CONFLICT DO NOTHING;

INSERT INTO public.horario_asignatura_importada
  (periodo_id, importacion_id, carrera_id, asignatura_id, codigo, nombre, ciclo,
   malla_referencia, creditos, horas_teoria, horas_practica, horas_laboratorio)
SELECT DISTINCT m.periodo_id, m.importacion_id, c.id, a.id, a.codigo, a.nombre, g.ciclo,
       p.codigo, a.creditos, a.horas_teoria, a.horas_practica, a.horas_laboratorio
FROM public.horario_materia m
JOIN public.horario_materia_oferta x ON x.materia_id=m.id
JOIN public.oferta_curso o ON o.id=x.oferta_id AND o.periodo_id=m.periodo_id
JOIN public.asignatura a ON a.id=o.asignatura_id
JOIN public.grupo_academico g ON g.id=o.grupo_id AND g.periodo_id=o.periodo_id
JOIN public.plan_estudio p ON p.id=g.plan_id
JOIN public.carrera c ON c.id=p.carrera_id
ON CONFLICT DO NOTHING;

-- Para datos históricos importados que no tengan una oferta asociada, conserva
-- los campos que ya estaban en el JSON origen en la entidad normalizada.
INSERT INTO public.horario_asignatura_importada
  (periodo_id, importacion_id, carrera_id, codigo, nombre, ciclo, malla_referencia)
SELECT DISTINCT m.periodo_id, m.importacion_id, c.id,
       NULLIF(btrim(m.origen->>'codigo'), ''),
       COALESCE(NULLIF(btrim(m.origen->>'nombre'), ''), NULLIF(btrim(m.origen->>'codigo'), ''), 'Asignatura importada'),
       NULLIF(m.origen->>'ciclo_resuelto', '')::smallint,
       m.origen->>'malla'
FROM public.horario_materia m
JOIN public.grupo_academico g ON g.id=m.grupo_id AND g.periodo_id=m.periodo_id
JOIN public.plan_estudio p ON p.id=g.plan_id
JOIN public.carrera c ON c.id=p.carrera_id
WHERE m.tipo='CLASE' AND NOT EXISTS (
  SELECT 1 FROM public.horario_materia_oferta x WHERE x.materia_id=m.id
)
ON CONFLICT DO NOTHING;

INSERT INTO public.horario_materia_asignatura (materia_id, periodo_id, asignatura_importada_id, orden)
SELECT m.id, m.periodo_id, a.id,
       row_number() OVER (PARTITION BY m.id ORDER BY a.codigo, a.id)::smallint
FROM public.horario_materia m
JOIN public.horario_materia_oferta x ON x.materia_id=m.id
JOIN public.oferta_curso o ON o.id=x.oferta_id
JOIN public.asignatura original ON original.id=o.asignatura_id
JOIN public.grupo_academico g ON g.id=o.grupo_id AND g.periodo_id=o.periodo_id
JOIN public.plan_estudio p ON p.id=g.plan_id
JOIN public.carrera c ON c.id=p.carrera_id
JOIN public.horario_asignatura_importada a
  ON a.periodo_id=m.periodo_id AND a.carrera_id=c.id AND a.asignatura_id=original.id
 AND a.ciclo IS NOT DISTINCT FROM g.ciclo
ON CONFLICT DO NOTHING;

INSERT INTO public.horario_materia_asignatura (materia_id, periodo_id, asignatura_importada_id, orden)
SELECT m.id, m.periodo_id, a.id, 1
FROM public.horario_materia m
JOIN public.grupo_academico legacy_group ON legacy_group.id=m.grupo_id AND legacy_group.periodo_id=m.periodo_id
JOIN public.plan_estudio legacy_plan ON legacy_plan.id=legacy_group.plan_id
JOIN public.carrera legacy_career ON legacy_career.id=legacy_plan.carrera_id
JOIN public.horario_asignatura_importada a
  ON a.periodo_id=m.periodo_id AND a.importacion_id=m.importacion_id
 AND a.carrera_id=legacy_career.id
 AND lower(btrim(COALESCE(a.malla_referencia,'')))=lower(btrim(COALESCE(legacy_plan.codigo,'')))
 AND upper(COALESCE(a.codigo,''))=upper(COALESCE(m.origen->>'codigo',''))
 AND a.ciclo IS NOT DISTINCT FROM COALESCE(NULLIF(m.origen->>'ciclo_resuelto','')::smallint,legacy_group.ciclo)
WHERE m.tipo='CLASE' AND NOT EXISTS (
  SELECT 1 FROM public.horario_materia_asignatura x WHERE x.materia_id=m.id
)
ON CONFLICT DO NOTHING;


