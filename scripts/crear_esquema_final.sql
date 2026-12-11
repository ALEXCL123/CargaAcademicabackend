\set ON_ERROR_STOP on
BEGIN;
SELECT pg_advisory_xact_lock(4071321);
CREATE TABLE IF NOT EXISTS public.carga_migracion (archivo text PRIMARY KEY, sha256 text NOT NULL, aplicada timestamptz NOT NULL DEFAULT now());
\ir ../migrations/001_esquema.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('001_esquema.sql','946e7c3c087f54d16636ab56c51f6c669801ca241d4402a7dd7b95ae9635ca17');
\ir ../migrations/002_funciones_aplicacion.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('002_funciones_aplicacion.sql','d2f2571f3301faabd8bf07a98a44ab983d8d6d5597503d84c9f2d0d29278c7eb');
\ir ../migrations/003_revision_academica.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('003_revision_academica.sql','602b91f71a5cb65fa84a25518defc216dfa8e15f606a76819dbdf8244bb13ffb');
\ir ../migrations/004_flujo_carga.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('004_flujo_carga.sql','a3e25fc756af9fe8c1eb7a4ac2f79911dfffe17b1b6d6a70727ac6c240c8ea1a');
\ir ../migrations/005_horas_regulares.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('005_horas_regulares.sql','515b695ebb9cadf7558648fc000cee7e276d7828c807538a1a97ac80138659d1');
\ir ../migrations/006_codigo_personal.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('006_codigo_personal.sql','e73a68bc65fdd4fdbe1f225aec771bf5ac809896f38c704ad080129e5da84d0f');
\ir ../migrations/007_departamento_ciencias_basicas.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('007_departamento_ciencias_basicas.sql','c5b7dc1deae0c47d4c22b2b962e2007ae1c81978e9c2b5957ad2000f816aba33');
\ir ../migrations/008_docencia_externa_por_periodo.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('008_docencia_externa_por_periodo.sql','e5eace97b2b5a2d25594fa550314807192467acf0deef0945b07b5108d2fbe03');
\ir ../migrations/009_suspension_docencia_externa.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('009_suspension_docencia_externa.sql','4599fcaa85303f5d3f7dab1607c05a3dfac897c582314c2bd039255ea4239fe1');
\ir ../migrations/010_horarios_importados.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('010_horarios_importados.sql','01e0544026b7eeb921446784576fc5b2ec066b9e249636118e806b5a7d3b66f2');
\ir ../migrations/011_flujo_horario_word.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('011_flujo_horario_word.sql','51f9357b6f9615ca27200febee3f76f876aebb90473485cb25bd9d0582559b26');
\ir ../migrations/012_horario_desde_word.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('012_horario_desde_word.sql','3becfb5136d8523cc0ff766c33286c3e47dafd3979d3b07ea153c432ea068d4a');
\ir ../migrations/013_eliminar_importaciones_controlado.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('013_eliminar_importaciones_controlado.sql','62207a32cfc20ef09b82981dc5de9591921f9cd31f85afcd0da1c4b8c8c6d337');
\ir ../migrations/014_fichas_docentes_pendientes.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('014_fichas_docentes_pendientes.sql','51c4f3bbd567f15511af716f0fd9464021891f2712a94ab5a1de874d1da41f15');
\ir ../migrations/015_reemplazo_docente_word.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('015_reemplazo_docente_word.sql','6f20c1e6a64c2943749d6751855ce81e4e4866472c933c94f9694eb7620063a2');
\ir ../migrations/016_autorizar_cruce_aula_practicas.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('016_autorizar_cruce_aula_practicas.sql','2e73ad9f5708dd2f8f6c1551e2af3352eefa4f4ec920af53727f5d390d56f5c6');
\ir ../migrations/017_cursos_dirigidos.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('017_cursos_dirigidos.sql','6bfc02b5f0a8ab8a24b0aac102331a098b496ce9b2e38eb170de6f33b5f664b4');
\ir ../migrations/018_docencia_externa_ambas_carreras.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('018_docencia_externa_ambas_carreras.sql','7e7fcb08d29eee877579a437d1da2c93a057c65386b8274b1b42dc018cc7c8f3');
\ir ../migrations/019_docencia_ambas_carreras.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('019_docencia_ambas_carreras.sql','6be71823189b0183f77aae71e41abf99f96d1564f431b0fd0882e8568c68e9ab');
\ir ../migrations/020_asignar_aula_pendiente_word.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('020_asignar_aula_pendiente_word.sql','6d58a1265608dc016b4c89ca8a699e7936704aab499f4ee76a94537694572d8d');
\ir ../migrations/021_aula_pendiente_texto.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('021_aula_pendiente_texto.sql','27b70af4aeedae1ad651e5a7bab1aa7e0a66061c4c43edff02c36b6bc1f72980');
\ir ../migrations/022_editar_aula_manual_word.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('022_editar_aula_manual_word.sql','267293411e57c0c68e4de12e45a65456d0f7ec67535895cf645b88d24cf7a0b2');
\ir ../migrations/023_fusiones_programadas.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('023_fusiones_programadas.sql','bc0cb1401cf92d8c05d7a3b951f609870d72219286fbdac8fe55c07c5df8f58e');
\ir ../migrations/024_liberar_ocupacion_fusionada.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('024_liberar_ocupacion_fusionada.sql','8ba0c3813d4bd894565e8e1f226bb5973d18c7b93357c3060426bc8964299484');
\ir ../migrations/025_finalizar_horario_fusionado.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('025_finalizar_horario_fusionado.sql','ee2567e246f8390f6c082f74c235955f9c0f8ed509daf1a6980daa1e3b6a0984');
\ir ../migrations/026_registros_semestrales.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('026_registros_semestrales.sql','c7614d19be44dfea54a327ad110ff19a56d9cfb150d086319b1bfdd7a2e7a0cc');
\ir ../migrations/027_administrar_combinaciones_fusion.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('027_administrar_combinaciones_fusion.sql','de1ee21f38f36b543e71c68c007c5e77d504815d97acd2233fec46b454ae6719');
\ir ../migrations/028_identidad_combinaciones_fusion.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('028_identidad_combinaciones_fusion.sql','6cd62002b21b3e790a989da90d4544e8ba00e1651dfa9419f829606cbb8fd671');
\ir ../migrations/029_asignaturas_por_semestre.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('029_asignaturas_por_semestre.sql','81f6cd596082970cac72d1bb65a5af4aa77c084c5ef27b57173ed8e422c409b8');
\ir ../migrations/030_relaciones_y_fusiones_historicas.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('030_relaciones_y_fusiones_historicas.sql','5c135adab1d577a544dd2278ae0df3becfd119223965cbf02bf74e6d0f52fe30');
\ir ../migrations/031_dirigidos_unicidad_previa.sql
INSERT INTO public.carga_migracion(archivo,sha256) VALUES ('031_dirigidos_unicidad_previa.sql','60560b9c939c4c677360e1f4d04ee161da7cc8e08355b545ce8b46435a7ceaa5');
COMMIT;
