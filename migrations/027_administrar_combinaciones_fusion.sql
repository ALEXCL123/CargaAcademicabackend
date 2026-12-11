ALTER TABLE public.periodo_fusion_permitida
  ADD COLUMN cursos jsonb,
  ADD COLUMN activa boolean NOT NULL DEFAULT true;

WITH iniciales AS (
  SELECT * FROM jsonb_to_recordset($equivalencias$
[
{"escuela":"EIIB","combinacion":"AEI11/EI101/EI102","cursos":[{"codigo":"EI101","nombre":"Fundamentos de la Educación Inicial"},{"codigo":"EI102","nombre":"Cultura de crianza"},{"codigo":"AEI11","nombre":"Cultura de crianza y fundamentos de Educación Inicial"}]},
{"escuela":"EIIB","combinacion":"AGG2/EI103","cursos":[{"codigo":"EI103","nombre":"Matemática básica"},{"codigo":"AGG2","nombre":"Matemática básica"}]},
{"escuela":"EIIB","combinacion":"AGG8/EI104","cursos":[{"codigo":"EI104","nombre":"Biología"},{"codigo":"AGG8","nombre":"Biología humana"}]},
{"escuela":"EIIB","combinacion":"AGG4/EI105","cursos":[{"codigo":"EI105","nombre":"Geografía y recursos naturales"},{"codigo":"AGG4","nombre":"Geografía y recursos naturales"}]},
{"escuela":"EIIB","combinacion":"AEI24/EI106","cursos":[{"codigo":"EI106","nombre":"Lenguaje"},{"codigo":"AEI24","nombre":"Lenguaje"}]},
{"escuela":"EIIB","combinacion":"AEI34/EI107","cursos":[{"codigo":"EI107","nombre":"Antropología"},{"codigo":"AEI34","nombre":"Introducción a la antropología general"}]},
{"escuela":"EIIB","combinacion":"AEI21/EI201","cursos":[{"codigo":"EI201","nombre":"Teoría de la educación"},{"codigo":"AEI21","nombre":"Teorías y corrientes pedagógicas"}]},
{"escuela":"EIIB","combinacion":"AGG7/EI205","cursos":[{"codigo":"EI205","nombre":"Psicología"},{"codigo":"AGG7","nombre":"Psicología"}]},
{"escuela":"EIIB","combinacion":"AGG11/EI206","cursos":[{"codigo":"EI206","nombre":"Métodos de estudio"},{"codigo":"AGG11","nombre":"Metodología del estudio universitario"}]},
{"escuela":"EIIB","combinacion":"AGG3/EI207","cursos":[{"codigo":"EI207","nombre":"Historia del Perú y del Mundo"},{"codigo":"AGG3","nombre":"Historia del Perú y del Mundo"}]},
{"escuela":"EIIB","combinacion":"AEI51/EI301/EIE05","cursos":[{"codigo":"EI301","nombre":"Expresión gráfico plástica"},{"codigo":"EIE05","nombre":"Taller de creatividad"},{"codigo":"AEI51","nombre":"Creatividad y expresión gráfico-plástica"}]},
{"escuela":"EIIB","combinacion":"AEI43/EI302","cursos":[{"codigo":"EI302","nombre":"Didáctica de la estimulación I"},{"codigo":"AEI43","nombre":"Didáctica y estrategias de enseñanza"}]},
{"escuela":"EIIB","combinacion":"AGG12/EI303","cursos":[{"codigo":"EI303","nombre":"Realidad nacional"},{"codigo":"AGG12","nombre":"Realidad nacional"}]},
{"escuela":"EIIB","combinacion":"AGG6/EI305","cursos":[{"codigo":"EI305","nombre":"Filosofía"},{"codigo":"AGG6","nombre":"Filosofía y ética"}]},
{"escuela":"EIIB","combinacion":"AEI74/EI307","cursos":[{"codigo":"EI307","nombre":"Educación intercultural bilingüe"},{"codigo":"AEI74","nombre":"Educación intercultural bilingüe en el Perú"}]},
{"escuela":"EIIB","combinacion":"AEI33/EI401","cursos":[{"codigo":"EI401","nombre":"Teoría del diseño curricular I"},{"codigo":"AEI33","nombre":"Teoría curricular"}]},
{"escuela":"EIIB","combinacion":"AEI22/EI403/EI703","cursos":[{"codigo":"EI403","nombre":"Educación lúdica"},{"codigo":"EI703","nombre":"Matemática andina"},{"codigo":"AEI22","nombre":"Matemática creativa lúdica pedagógica"}]},
{"escuela":"EIIB","combinacion":"AEI31/EI404","cursos":[{"codigo":"EI404","nombre":"Psicología del desarrollo y aprendizaje"},{"codigo":"AEI31","nombre":"Psicología del desarrollo y problemas de aprendizaje"}]},
{"escuela":"EIIB","combinacion":"AEI44/EI405","cursos":[{"codigo":"EI405","nombre":"Antropología educativa"},{"codigo":"AEI44","nombre":"Teorías de la cultura"}]},
{"escuela":"EIIB","combinacion":"AGG13/EI406","cursos":[{"codigo":"EI406","nombre":"TICs aplicadas a la educación"},{"codigo":"AGG13","nombre":"Ofimática e Internet"}]},
{"escuela":"EIIB","combinacion":"AEI54/EI407","cursos":[{"codigo":"EI407","nombre":"Cosmovisión andino amazónico"},{"codigo":"AEI54","nombre":"Cultura e ideología"}]},
{"escuela":"EIIB","combinacion":"AEI42/EI501","cursos":[{"codigo":"EI501","nombre":"Teoría del diseño curricular II"},{"codigo":"AEI42","nombre":"Planificación curricular para el nivel inicial"}]},
{"escuela":"EIIB","combinacion":"AEI53/EI503","cursos":[{"codigo":"EI503","nombre":"Material educativo intercultural en cuna"},{"codigo":"AEI53","nombre":"Fundamentación y diseño de materiales curriculares"}]},
{"escuela":"EIIB","combinacion":"AEI73/EI504","cursos":[{"codigo":"EI504","nombre":"Evaluación educativa"},{"codigo":"AEI73","nombre":"Evaluación educativa"}]},
{"escuela":"EIIB","combinacion":"AEI46/EI505","cursos":[{"codigo":"EI505","nombre":"Filosofía de la educación"},{"codigo":"AEI46","nombre":"Filosofía de la educación"}]},
{"escuela":"EIIB","combinacion":"AGG9/EI506","cursos":[{"codigo":"EI506","nombre":"Legislación educativa"},{"codigo":"AGG9","nombre":"Derechos humanos y constitución política"}]},
{"escuela":"EIIB","combinacion":"AEI64/EI507","cursos":[{"codigo":"EI507","nombre":"Historia de la educación peruana"},{"codigo":"AEI64","nombre":"Enfoques y modelos de diversidad cultural en educación"}]},
{"escuela":"EIIB","combinacion":"AEI62/EI601","cursos":[{"codigo":"EI601","nombre":"Didáctica del área de comunicación"},{"codigo":"AEI62","nombre":"Didáctica en comunicación"}]},
{"escuela":"EIIB","combinacion":"AEI78/EI603","cursos":[{"codigo":"EI603","nombre":"Material educativo intercultural en jardín"},{"codigo":"AEI78","nombre":"Taller de elaboración de materiales didácticos"}]},
{"escuela":"EIIB","combinacion":"AEI41/EI604","cursos":[{"codigo":"EI604","nombre":"Educación psicomotriz"},{"codigo":"AEI41","nombre":"Educación psicomotriz primera y segunda infancia"}]},
{"escuela":"EIIB","combinacion":"AEI56/EI605","cursos":[{"codigo":"EI605","nombre":"Estadística aplicada a la educación"},{"codigo":"AEI56","nombre":"Manejo de software e interpretación de estadística"}]},
{"escuela":"EIIB","combinacion":"AEI63/EI606","cursos":[{"codigo":"EI606","nombre":"Gestión educativa"},{"codigo":"AEI63","nombre":"Gestión y planificación estratégica en la educación"}]},
{"escuela":"EIIB","combinacion":"AEI45/EI607","cursos":[{"codigo":"EI607","nombre":"Quechua I"},{"codigo":"AEI45","nombre":"Quechua I"}]},
{"escuela":"EIIB","combinacion":"AEI72/EI701","cursos":[{"codigo":"EI701","nombre":"Didáctica en el área de matemática"},{"codigo":"AEI72","nombre":"Didáctica del área de matemática"}]},
{"escuela":"EIIB","combinacion":"AEI61/EI704","cursos":[{"codigo":"EI704","nombre":"Teatro"},{"codigo":"AEI61","nombre":"Expresión artística en educación inicial"}]},
{"escuela":"EIIB","combinacion":"AEI66/EI705","cursos":[{"codigo":"EI705","nombre":"Metodología de la investigación científica"},{"codigo":"AEI66","nombre":"Introducción a la ciencia"}]},
{"escuela":"EIIB","combinacion":"AEI55/EI707","cursos":[{"codigo":"EI707","nombre":"Quechua II"},{"codigo":"AEI55","nombre":"Quechua II"}]},
{"escuela":"EIIB","combinacion":"AEI82/EI801","cursos":[{"codigo":"EI801","nombre":"Didáctica en el área de ciencia y ambiente"},{"codigo":"AEI82","nombre":"Didáctica en ciencia y tecnología"}]},
{"escuela":"EIIB","combinacion":"AEI81/EI802","cursos":[{"codigo":"EI802","nombre":"Práctica preprofesional continua en cuna"},{"codigo":"AEI81","nombre":"Práctica preprofesional docente en primera infancia"}]},
{"escuela":"EIIB","combinacion":"AEI83/EI806","cursos":[{"codigo":"EI806","nombre":"Metodología de la enseñanza de L1"},{"codigo":"AEI83","nombre":"Didáctica especializada en educación intercultural bilingüe"}]},
{"escuela":"EIIB","combinacion":"AEI65/EI807","cursos":[{"codigo":"EI807","nombre":"Quechua III"},{"codigo":"AEI65","nombre":"Quechua III"}]},
{"escuela":"EIIB","combinacion":"AEI52/EI901","cursos":[{"codigo":"EI901","nombre":"Didáctica en el área de personal social"},{"codigo":"AEI52","nombre":"Didáctica del personal social"}]},
{"escuela":"EIIB","combinacion":"AEI91/EI902","cursos":[{"codigo":"EI902","nombre":"Práctica preprofesional continua en jardín"},{"codigo":"AEI91","nombre":"Práctica preprofesional docente en segunda infancia"}]},
{"escuela":"EIIB","combinacion":"AEI76/EI904","cursos":[{"codigo":"EI904","nombre":"Taller de tesis I"},{"codigo":"AEI76","nombre":"Metodología de la investigación cuantitativa"}]},
{"escuela":"EIIB","combinacion":"AEI02/EI1001","cursos":[{"codigo":"EI1001","nombre":"Práctica preprofesional intensiva"},{"codigo":"AEI02","nombre":"Práctica preprofesional docente en EIB en segunda infancia"}]},
{"escuela":"EIIB","combinacion":"AEI95/EI1002","cursos":[{"codigo":"EI1002","nombre":"Literatura infantil"},{"codigo":"AEI95","nombre":"Didáctica literaria para niños EIB"}]},
{"escuela":"EIIB","combinacion":"AEI94/EI1003","cursos":[{"codigo":"EI1003","nombre":"Taller de tesis II"},{"codigo":"AEI94","nombre":"Desarrollo de la investigación científica"}]},
{"escuela":"EIIB","combinacion":"AEI68/EIE06","cursos":[{"codigo":"EIE06","nombre":"Trastornos infantiles"},{"codigo":"AEI68","nombre":"Psicopedagogía"}]},
{"escuela":"EIIB","combinacion":"AEI96/EIE07","cursos":[{"codigo":"EIE07","nombre":"Pedagogía intercultural"},{"codigo":"AEI96","nombre":"Políticas de la educación intercultural bilingüe"}]},
{"escuela":"EIIB","combinacion":"AEI67/EIE08","cursos":[{"codigo":"EIE08","nombre":"Lúdica andina"},{"codigo":"AEI67","nombre":"Didáctica de la estimulación oportuna"}]},
{"escuela":"EIIB","combinacion":"AEI77/EIE10","cursos":[{"codigo":"EIE10","nombre":"Gestión del currículo intercultural"},{"codigo":"AEI77","nombre":"Sistemas de gestión en educación"}]}
]
$equivalencias$::jsonb) AS c(escuela text,combinacion text,cursos jsonb)
)
INSERT INTO public.periodo_fusion_permitida(periodo_id,escuela,combinacion,cursos)
SELECT p.id,c.escuela,c.combinacion,c.cursos
FROM public.periodo_academico p CROSS JOIN iniciales c
WHERE NOT p.registro_semestral OR EXISTS (
  SELECT 1 FROM public.periodo_fusion_permitida f
  WHERE f.periodo_id=p.id AND f.escuela=c.escuela AND f.combinacion=c.combinacion
)
ON CONFLICT (periodo_id,escuela,combinacion) DO UPDATE SET cursos=EXCLUDED.cursos;

ALTER TABLE public.periodo_fusion_permitida
  ALTER COLUMN cursos SET NOT NULL,
  ADD CHECK (jsonb_typeof(cursos)='array' AND jsonb_array_length(cursos)>=2);
