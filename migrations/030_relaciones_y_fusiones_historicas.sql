-- Identidad de escuela y vínculo compuesto para impedir cruces de ámbito.
ALTER TABLE public.periodo_fusion_permitida ADD COLUMN carrera_id bigint REFERENCES public.carrera(id);
UPDATE public.periodo_fusion_permitida f SET carrera_id=c.id FROM public.carrera c WHERE c.codigo=f.escuela;
ALTER TABLE public.periodo_fusion_permitida ALTER COLUMN carrera_id SET NOT NULL,
  ADD UNIQUE(id,periodo_id,carrera_id);
CREATE FUNCTION public.fusion_registro_escuela() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT c.id INTO NEW.carrera_id FROM public.carrera c WHERE c.codigo=NEW.escuela;
  RETURN NEW;
END $$;
CREATE TRIGGER fusion_registro_escuela BEFORE INSERT OR UPDATE OF escuela,carrera_id
  ON public.periodo_fusion_permitida FOR EACH ROW EXECUTE FUNCTION public.fusion_registro_escuela();

CREATE TABLE public.periodo_fusion_curso (
  combinacion_id bigint NOT NULL,
  periodo_id bigint NOT NULL,
  carrera_id bigint NOT NULL,
  id uuid NOT NULL,
  orden integer NOT NULL CHECK(orden>0),
  codigo text,
  nombre text NOT NULL,
  nota text,
  asignatura_id bigint,
  PRIMARY KEY(combinacion_id,id),
  UNIQUE(combinacion_id,orden),
  FOREIGN KEY(combinacion_id,periodo_id,carrera_id)
    REFERENCES public.periodo_fusion_permitida(id,periodo_id,carrera_id) ON DELETE CASCADE,
  FOREIGN KEY(asignatura_id) REFERENCES public.asignatura(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX periodo_fusion_curso_codigo_uq ON public.periodo_fusion_curso(combinacion_id,upper(btrim(codigo))) WHERE codigo IS NOT NULL;

CREATE FUNCTION public.fusion_curso_escuela() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.asignatura_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.asignatura a LEFT JOIN public.periodo_asignatura_registro r
      ON r.periodo_id=NEW.periodo_id AND r.asignatura_id=a.id
    JOIN public.plan_estudio p ON p.id=COALESCE(r.plan_id,a.plan_id)
    WHERE a.id=NEW.asignatura_id AND p.carrera_id=NEW.carrera_id
  ) THEN RAISE EXCEPTION 'La ficha de la combinación debe pertenecer a su escuela y semestre.' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fusion_curso_escuela BEFORE INSERT OR UPDATE OF asignatura_id,carrera_id,periodo_id
  ON public.periodo_fusion_curso FOR EACH ROW EXECUTE FUNCTION public.fusion_curso_escuela();

-- Incorporar las fichas generales que ya se vinculaban en combinaciones registradas.
INSERT INTO public.periodo_asignatura_registro(periodo_id,asignatura_id,plan_id,departamento_id,codigo,nombre,ciclo,creditos,
  horas_teoria,horas_practica,horas_laboratorio,horas_computables,requisito_texto,activa,origen)
SELECT DISTINCT f.periodo_id,a.id,a.plan_id,a.departamento_id,a.codigo,a.nombre,a.ciclo,a.creditos,
  a.horas_teoria,a.horas_practica,a.horas_laboratorio,a.horas_computables,a.requisito_texto,a.activa,'CATALOGO_AL_MIGRAR'
FROM public.periodo_fusion_permitida f CROSS JOIN LATERAL jsonb_array_elements(f.cursos) curso
JOIN public.asignatura a ON a.id::text=curso->>'asignatura_id' JOIN public.plan_estudio p ON p.id=a.plan_id
WHERE p.carrera_id=f.carrera_id ON CONFLICT(periodo_id,asignatura_id) DO NOTHING;

CREATE FUNCTION public.fusion_persistir_cursos() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.periodo_fusion_curso WHERE combinacion_id=NEW.id;
  INSERT INTO public.periodo_fusion_curso(combinacion_id,periodo_id,carrera_id,id,orden,codigo,nombre,nota,asignatura_id)
  SELECT NEW.id,NEW.periodo_id,NEW.carrera_id,(curso->>'id')::uuid,orden,NULLIF(curso->>'codigo',''),
    COALESCE(curso->>'nombre',''),curso->>'nota',NULLIF(curso->>'asignatura_id','')::bigint
  FROM jsonb_array_elements(NEW.cursos) WITH ORDINALITY AS c(curso,orden);
  RETURN NULL;
END $$;
CREATE TRIGGER fusion_persistir_cursos AFTER INSERT OR UPDATE OF cursos
  ON public.periodo_fusion_permitida FOR EACH ROW EXECUTE FUNCTION public.fusion_persistir_cursos();
UPDATE public.periodo_fusion_permitida SET cursos=cursos;

-- Los registros antiguos siguen disponibles para las claves foráneas de carga
-- y Word. El flujo de consulta usa una sola representación con una foto histórica.
ALTER TABLE public.horario_fusion
  DROP CONSTRAINT horario_fusion_combinacion_permitida_id_fkey,
  ALTER COLUMN materia_principal_id DROP NOT NULL,
  ADD COLUMN fusion_legacy_id bigint UNIQUE REFERENCES public.fusion(id) ON DELETE CASCADE,
  ADD COLUMN detalle_legacy jsonb,
  ADD CHECK ((fusion_legacy_id IS NULL AND materia_principal_id IS NOT NULL) OR
             (fusion_legacy_id IS NOT NULL AND materia_principal_id IS NULL AND detalle_legacy IS NOT NULL)),
  ADD FOREIGN KEY(combinacion_permitida_id,periodo_id,carrera_id)
    REFERENCES public.periodo_fusion_permitida(id,periodo_id,carrera_id) ON DELETE SET NULL(combinacion_permitida_id);

WITH historial AS (
  SELECT f.id,f.periodo_id,min(p.carrera_id) carrera_id,
    string_agg(upper(btrim(a.codigo)),'/' ORDER BY upper(btrim(a.codigo)) COLLATE "C") combinacion,
    jsonb_agg(jsonb_build_object('id',a.id::text,'codigo',a.codigo,'nombre',a.nombre,'plan',p.codigo,
     'carrera',c.codigo,'carrera_nombre',c.nombre,'creditos',a.creditos,'teoria',a.horas_teoria,
     'practica',a.horas_practica,'laboratorio',a.horas_laboratorio) ORDER BY a.id) cursos
  FROM public.fusion f JOIN public.fusion_asignatura fa ON fa.fusion_id=f.id JOIN public.asignatura a ON a.id=fa.asignatura_id
  JOIN public.plan_estudio p ON p.id=a.plan_id JOIN public.carrera c ON c.id=p.carrera_id GROUP BY f.id
)
INSERT INTO public.horario_fusion(periodo_id,carrera_id,combinacion,grupo,cursos,
  combinacion_permitida_id,fusion_legacy_id,detalle_legacy)
SELECT h.periodo_id,h.carrera_id,h.combinacion,'LEGACY:'||f.id,h.cursos,permitida.id,f.id,
  jsonb_build_object('nombre',f.nombre,'resolucion_id',f.resolucion_id::text,'numero',d.numero,
  'horas_compartidas',f.horas_compartidas,'habilitada',f.habilitada,
  'autorizada',COALESCE(f.habilitada AND f.horas_compartidas>0 AND d.contenido_pdf IS NOT NULL,false),
  'verificada',permitida.id IS NOT NULL AND (SELECT count(DISTINCT curso->>'carrera')=1 FROM jsonb_array_elements(h.cursos) curso))
FROM historial h JOIN public.fusion f ON f.id=h.id LEFT JOIN public.documento d ON d.id=f.resolucion_id
LEFT JOIN public.periodo_fusion_permitida permitida
  ON permitida.periodo_id=h.periodo_id AND permitida.carrera_id=h.carrera_id AND permitida.combinacion=h.combinacion AND permitida.activa;

CREATE TABLE public.horario_fusion_materia (
  fusion_id bigint NOT NULL REFERENCES public.horario_fusion(id) ON DELETE CASCADE,
  materia_id bigint PRIMARY KEY,
  periodo_id bigint NOT NULL,
  principal boolean NOT NULL,
  FOREIGN KEY(materia_id,periodo_id) REFERENCES public.horario_materia(id,periodo_id) ON DELETE CASCADE
);
CREATE INDEX horario_fusion_materia_fusion_idx ON public.horario_fusion_materia(fusion_id);

CREATE FUNCTION public.fusion_persistir_materias() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.materia_principal_id IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (
    SELECT 1 FROM unnest(array_prepend(NEW.materia_principal_id,NEW.materias_consolidadas)) miembros(materia_id)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.horario_materia m JOIN public.horario_grupo_importado g ON g.id=m.grupo_importado_id
      WHERE m.id=miembros.materia_id AND m.periodo_id=NEW.periodo_id AND g.carrera_id=NEW.carrera_id
    )
  ) THEN RAISE EXCEPTION 'Las materias de la fusión deben compartir escuela y semestre.' USING ERRCODE='23514'; END IF;
  DELETE FROM public.horario_fusion_materia WHERE fusion_id=NEW.id;
  INSERT INTO public.horario_fusion_materia(fusion_id,materia_id,periodo_id,principal)
  SELECT NEW.id,miembros.materia_id,NEW.periodo_id,miembros.materia_id=NEW.materia_principal_id
  FROM unnest(array_prepend(NEW.materia_principal_id,NEW.materias_consolidadas)) miembros(materia_id);
  RETURN NULL;
END $$;
CREATE TRIGGER fusion_persistir_materias AFTER INSERT OR UPDATE OF materia_principal_id,materias_consolidadas,periodo_id,carrera_id
  ON public.horario_fusion FOR EACH ROW EXECUTE FUNCTION public.fusion_persistir_materias();
UPDATE public.horario_fusion SET materias_consolidadas=materias_consolidadas WHERE materia_principal_id IS NOT NULL;

CREATE OR REPLACE VIEW public.horario_materia_consolidada AS
 SELECT periodo_id,fusion_id,materia_id FROM public.horario_fusion_materia WHERE NOT principal;
