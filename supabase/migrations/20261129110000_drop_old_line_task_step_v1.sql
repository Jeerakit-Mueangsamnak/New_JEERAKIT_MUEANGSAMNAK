-- Cloud still had the 3-argument line_task_step of 20261015090000 (20261113100000 drops it; a later
-- re-run on Cloud brought it back). It reads the driver columns removed by 20261129100000, so it is dropped.
-- The app calls only line_task_step(text, uuid, text, text, text[]).
-- 20261129100000_line_jobs_to_staff_v1 was run in the SQL Editor (2026-11-29): its history row is recorded here.
BEGIN;

DROP FUNCTION IF EXISTS public.line_task_step(text, uuid, text);

INSERT INTO supabase_migrations.schema_migrations (version, name)
SELECT '20261129100000', 'line_jobs_to_staff_v1'
 WHERE NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261129100000');

COMMIT;
