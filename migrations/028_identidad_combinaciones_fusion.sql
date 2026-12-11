ALTER TABLE public.periodo_fusion_permitida
  DROP CONSTRAINT periodo_fusion_permitida_pkey,
  ALTER COLUMN combinacion DROP NOT NULL,
  ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

CREATE UNIQUE INDEX periodo_fusion_vigente_uq
  ON public.periodo_fusion_permitida(periodo_id,escuela,combinacion)
  WHERE activa AND combinacion IS NOT NULL;

UPDATE public.periodo_fusion_permitida SET cursos=(
  SELECT jsonb_agg(curso || jsonb_build_object('id',gen_random_uuid()) ORDER BY orden)
  FROM jsonb_array_elements(cursos) WITH ORDINALITY AS c(curso,orden)
);

WITH pendientes(cursos) AS (
  VALUES
  ('[{"codigo":"","nombre":"Estimulación corporal y musical","nota":"Verificar el código de 2019."},{"codigo":"AEI23","nombre":"Arte y folklore peruano"}]'::jsonb),
  ('[{"codigo":"","nombre":"Salud infantil y pediatría","nota":"Verificar el código de 2019."},{"codigo":"","nombre":"Alimentación y nutrición infantil","nota":"Verificar el código de 2019."},{"codigo":"AEI32","nombre":"Salud deportiva y educación alimentaria"}]'::jsonb),
  ('[{"codigo":"EI306","nombre":"Taller de redacción"},{"codigo":"","nombre":"Producción de textos EIB","nota":"Verificar el código de 2019."},{"codigo":"AGG1","nombre":"Lengua castellana y argumentación"}]'::jsonb),
  ('[{"codigo":"","nombre":"Investigación cualitativa y cuantitativa","nota":"Verificar el código de 2019 cubierto por el sello."},{"codigo":"AEI85","nombre":"Metodología de investigación cualitativa y mixta"}]'::jsonb)
)
INSERT INTO public.periodo_fusion_permitida(periodo_id,escuela,combinacion,cursos)
SELECT p.id,'EIIB',NULL,(
  SELECT jsonb_agg(curso || jsonb_build_object('id',gen_random_uuid()) ORDER BY orden)
  FROM jsonb_array_elements(d.cursos) WITH ORDINALITY AS c(curso,orden)
)
FROM public.periodo_academico p CROSS JOIN pendientes d
WHERE NOT p.registro_semestral OR EXISTS (
  SELECT 1 FROM public.periodo_fusion_permitida f
  WHERE f.periodo_id=p.id AND f.escuela='EIIB'
    AND f.combinacion IN ('AEI11/EI101/EI102','AEI42/EI501','AEI62/EI601','AEI81/EI802')
);

ALTER TABLE public.horario_fusion
  ADD COLUMN combinacion_permitida_id bigint REFERENCES public.periodo_fusion_permitida(id) ON DELETE SET NULL;

UPDATE public.horario_fusion h
SET combinacion_permitida_id=(
  SELECT f.id FROM public.periodo_fusion_permitida f
  WHERE f.periodo_id=h.periodo_id AND f.escuela=c.codigo AND f.combinacion=h.combinacion
  ORDER BY f.activa DESC,f.id DESC LIMIT 1
)
FROM public.carrera c WHERE c.id=h.carrera_id;
