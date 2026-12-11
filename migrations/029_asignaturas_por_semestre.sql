-- El identificador general se conserva; los valores se registran por semestre.
ALTER TABLE public.periodo_asignatura_registro
  ADD COLUMN plan_id bigint REFERENCES public.plan_estudio(id),
  ADD COLUMN departamento_id bigint REFERENCES public.departamento_academico(id),
  ADD COLUMN codigo varchar(40),
  ADD COLUMN nombre varchar(240),
  ADD COLUMN ciclo smallint,
  ADD COLUMN creditos numeric(5,2),
  ADD COLUMN horas_teoria smallint,
  ADD COLUMN horas_practica smallint,
  ADD COLUMN horas_laboratorio smallint,
  ADD COLUMN horas_computables smallint,
  ADD COLUMN requisito_texto varchar(200),
  ADD COLUMN activa boolean DEFAULT true NOT NULL,
  ADD COLUMN origen text DEFAULT 'REGISTRO' NOT NULL,
  ADD COLUMN campos_word text[] DEFAULT '{}' NOT NULL;

WITH necesario AS (
  SELECT p.id periodo_id,a.id asignatura_id FROM public.periodo_academico p
  CROSS JOIN public.asignatura a WHERE NOT p.registro_semestral AND a.activa
  UNION SELECT periodo_id,asignatura_id FROM public.oferta_curso
  UNION SELECT periodo_id,asignatura_id FROM public.curso_dirigido
  UNION SELECT periodo_id,asignatura_id FROM public.horario_asignatura_importada WHERE asignatura_id IS NOT NULL
)
INSERT INTO public.periodo_asignatura_registro(periodo_id,asignatura_id)
SELECT periodo_id,asignatura_id FROM necesario ON CONFLICT DO NOTHING;

UPDATE public.periodo_asignatura_registro r SET
  plan_id=a.plan_id,departamento_id=a.departamento_id,codigo=a.codigo,nombre=a.nombre,ciclo=a.ciclo,
  creditos=a.creditos,horas_teoria=a.horas_teoria,horas_practica=a.horas_practica,
  horas_laboratorio=a.horas_laboratorio,horas_computables=a.horas_computables,
  requisito_texto=a.requisito_texto,activa=a.activa,origen='CATALOGO_AL_MIGRAR'
FROM public.asignatura a WHERE a.id=r.asignatura_id;

-- El Word confirmado es evidencia anterior a la migración. Solo se completa
-- un dato de una referencia inequívoca del mismo período, código, ciclo y escuela.
WITH candidatos AS (
 SELECT w.*,count(*) OVER(PARTITION BY w.periodo_id,w.asignatura_id) coincidencias
 FROM public.horario_asignatura_importada w
 JOIN public.horario_importacion i ON i.id=w.importacion_id AND i.confirmado
 JOIN public.asignatura a ON a.id=w.asignatura_id
 JOIN public.plan_estudio p ON p.id=a.plan_id AND p.carrera_id=w.carrera_id
 WHERE upper(btrim(w.codigo))=upper(btrim(a.codigo)) AND w.ciclo=a.ciclo
)
UPDATE public.periodo_asignatura_registro r SET
  nombre=CASE WHEN length(w.nombre)<=240 THEN w.nombre ELSE r.nombre END,
  creditos=COALESCE(w.creditos,r.creditos),
  horas_teoria=COALESCE(w.horas_teoria,r.horas_teoria),
  horas_practica=COALESCE(w.horas_practica,r.horas_practica),
  horas_laboratorio=COALESCE(w.horas_laboratorio,r.horas_laboratorio),
  horas_computables=CASE WHEN w.horas_teoria IS NOT NULL OR w.horas_practica IS NOT NULL OR w.horas_laboratorio IS NOT NULL
    THEN NULLIF(COALESCE(w.horas_teoria,r.horas_teoria)+COALESCE(w.horas_practica,r.horas_practica)+COALESCE(w.horas_laboratorio,r.horas_laboratorio),0)
    ELSE r.horas_computables END,
  origen='WORD_Y_CATALOGO',
  campos_word=array_remove(ARRAY[CASE WHEN length(w.nombre)<=240 THEN 'nombre' END,
    CASE WHEN w.creditos IS NOT NULL THEN 'creditos' END,CASE WHEN w.horas_teoria IS NOT NULL THEN 'horas_teoria' END,
    CASE WHEN w.horas_practica IS NOT NULL THEN 'horas_practica' END,CASE WHEN w.horas_laboratorio IS NOT NULL THEN 'horas_laboratorio' END],NULL)
FROM candidatos w WHERE w.coincidencias=1 AND w.periodo_id=r.periodo_id AND w.asignatura_id=r.asignatura_id;

ALTER TABLE public.periodo_asignatura_registro
  ALTER COLUMN plan_id SET NOT NULL,
  ALTER COLUMN codigo SET NOT NULL,
  ALTER COLUMN nombre SET NOT NULL,
  ADD CHECK (ciclo BETWEEN 1 AND 10),
  ADD CHECK (creditos>=0 AND horas_teoria>=0 AND horas_practica>=0 AND horas_laboratorio>=0 AND horas_computables>0);

CREATE UNIQUE INDEX periodo_asignatura_codigo_plan_uq ON public.periodo_asignatura_registro(periodo_id,plan_id,upper(btrim(codigo)));

CREATE VIEW public.asignatura_semestral AS
 SELECT periodo_id,asignatura_id AS id,plan_id,departamento_id,codigo,nombre,ciclo,creditos,
   horas_teoria,horas_practica,horas_laboratorio,horas_computables,requisito_texto,activa,origen,campos_word
 FROM public.periodo_asignatura_registro;
