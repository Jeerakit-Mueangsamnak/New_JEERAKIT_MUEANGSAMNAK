-- Jobs go to staff, not drivers (owner 2026-11-29).
--
-- The shop has no drivers of its own: a job (สั่งงาน of an appointment) is sent to a staff member's
-- own LINE (an app user, not the owner) and the staff member takes it step by step from LINE as the
-- driver did. LINE now reaches only three kinds of people: customers, the owner and staff.
--
-- 1. The driver list (store_settings.policies.delivery_drivers), driver LINE links, driver link codes,
--    the DRIVER chat menu and the DRIVERS people view are removed.
-- 2. line_tasks.job marks an appointment job (step by step); assignee_id is the staff member.
--    appointments.work_order.staff = { id: profile id, name } is the staff member on the job.
-- 3. Driver functions are replaced by job functions:
--      line_task_create_driver     -> line_task_create_job
--      line_driver_tasks_withdraw  -> line_job_tasks_withdraw
--      line_driver_accept_overdue  -> line_job_accept_overdue
--      line_driver_job             -> line_job_detail
--    and line_job_staff_list gives the dispatch window its list.
-- Cloud had no driver task, no driver LINE link and no dispatched appointment (2026-11-29): the guards
-- below stop the migration instead of dropping anything that is still in use.

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Nothing of the driver set-up may still be in use
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.line_tasks WHERE driver_code IS NOT NULL) THEN
        RAISE EXCEPTION 'STOP: line_tasks still has driver tasks';
    END IF;
    IF EXISTS (SELECT 1 FROM public.line_contacts WHERE driver_code IS NOT NULL) THEN
        RAISE EXCEPTION 'STOP: line_contacts still has driver links';
    END IF;
    IF EXISTS (SELECT 1 FROM public.appointments WHERE work_order ? 'driver') THEN
        RAISE EXCEPTION 'STOP: appointments still dispatched to drivers';
    END IF;
END $$;

-- Driver link codes are one-time codes for a list that no longer exists (none was ever used on Cloud).
DELETE FROM public.line_link_codes WHERE purpose = 'DRIVER';
DELETE FROM public.line_rich_menus WHERE kind = 'DRIVER';
UPDATE public.line_contacts SET rich_menu_kind = NULL WHERE rich_menu_kind = 'DRIVER';
UPDATE public.store_settings SET policies = policies - 'delivery_drivers' WHERE policies ? 'delivery_drivers';

-- ----------------------------------------------------------------------------
-- 1. Old driver functions
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.line_task_create_driver(uuid, text, text, text, uuid, jsonb, text);
DROP FUNCTION IF EXISTS public.line_link_code_create_driver(text);
DROP FUNCTION IF EXISTS public.line_driver_tasks_withdraw(uuid, text, jsonb);
DROP FUNCTION IF EXISTS public._line_driver_tasks_cancel(uuid, text, text, text, jsonb);
DROP FUNCTION IF EXISTS public.line_driver_accept_overdue();
DROP FUNCTION IF EXISTS public.line_driver_job(text, uuid);
DROP FUNCTION IF EXISTS public._line_driver_holds(public.appointments, text);
DROP FUNCTION IF EXISTS public._line_driver_active(text);
DROP FUNCTION IF EXISTS public._line_driver_name(text);
DROP FUNCTION IF EXISTS public._work_order_next_driver_stage(text, jsonb);

-- ----------------------------------------------------------------------------
-- 2. Tables
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS line_tasks_select_dispatch ON public.line_tasks;
DROP INDEX IF EXISTS public.line_tasks_driver_idx;
ALTER TABLE public.line_tasks DROP CONSTRAINT IF EXISTS line_tasks_target_check;
ALTER TABLE public.line_tasks DROP COLUMN IF EXISTS driver_code;
ALTER TABLE public.line_tasks ADD COLUMN IF NOT EXISTS job boolean NOT NULL DEFAULT false;
ALTER TABLE public.line_tasks ADD CONSTRAINT line_tasks_target_check CHECK (assignee_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS line_tasks_job_idx ON public.line_tasks (assignee_id, status) WHERE job;

-- Whoever may dispatch appointments sees the LINE state of job tasks.
CREATE POLICY line_tasks_select_dispatch ON public.line_tasks
    FOR SELECT TO authenticated
    USING (job AND (SELECT public.is_active_member()) AND (SELECT public.has_menu('appointments')));

DROP INDEX IF EXISTS public.line_contacts_driver_uidx;
ALTER TABLE public.line_contacts DROP CONSTRAINT IF EXISTS line_contacts_driver_code_check;
ALTER TABLE public.line_contacts DROP CONSTRAINT IF EXISTS line_contacts_one_target_check;
ALTER TABLE public.line_contacts DROP CONSTRAINT IF EXISTS line_contacts_linked_check;
ALTER TABLE public.line_contacts DROP COLUMN IF EXISTS driver_code;
ALTER TABLE public.line_contacts ADD CONSTRAINT line_contacts_one_target_check CHECK (num_nonnulls(profile_id, customer_id) <= 1);
ALTER TABLE public.line_contacts ADD CONSTRAINT line_contacts_linked_check CHECK (status <> 'LINKED' OR num_nonnulls(profile_id, customer_id) = 1);
ALTER TABLE public.line_contacts DROP CONSTRAINT IF EXISTS line_contacts_rich_menu_kind_check;
ALTER TABLE public.line_contacts ADD CONSTRAINT line_contacts_rich_menu_kind_check
    CHECK (rich_menu_kind IS NULL OR rich_menu_kind IN ('GENERAL', 'CUSTOMER', 'STAFF', 'OWNER'));

ALTER TABLE public.line_link_codes DROP CONSTRAINT IF EXISTS line_link_codes_purpose_check;
ALTER TABLE public.line_link_codes DROP CONSTRAINT IF EXISTS line_link_codes_target_check;
ALTER TABLE public.line_link_codes DROP COLUMN IF EXISTS driver_code;
ALTER TABLE public.line_link_codes ADD CONSTRAINT line_link_codes_purpose_check CHECK (purpose IN ('STAFF', 'CUSTOMER'));
ALTER TABLE public.line_link_codes ADD CONSTRAINT line_link_codes_target_check CHECK (
    (purpose = 'STAFF' AND profile_id IS NOT NULL AND customer_id IS NULL)
    OR (purpose = 'CUSTOMER' AND customer_id IS NOT NULL AND profile_id IS NULL));

ALTER TABLE public.line_rich_menus DROP CONSTRAINT IF EXISTS line_rich_menus_kind_check;
ALTER TABLE public.line_rich_menus ADD CONSTRAINT line_rich_menus_kind_check CHECK (kind IN ('GENERAL', 'CUSTOMER', 'STAFF', 'OWNER'));

-- ----------------------------------------------------------------------------
-- 3. Job helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._work_order_next_job_stage(p_appointment_type text, p_events jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT s.stage
      FROM unnest(public._work_order_stages(p_appointment_type)) WITH ORDINALITY AS s(stage, i)
     WHERE s.stage NOT IN ('DISPATCH', 'ACCEPT', 'CLOSED')
       AND NOT (s.stage = ANY (public._work_order_run_done(p_events)))
     ORDER BY s.i
     LIMIT 1;
$$;

/** The staff member on the job: work_order.staff.id (a profile id), NULL when nobody or not a uuid. */
CREATE OR REPLACE FUNCTION public._line_job_staff(p_work_order jsonb)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT CASE WHEN p_work_order -> 'staff' ->> 'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN (p_work_order -> 'staff' ->> 'id')::uuid END;
$$;

/** This staff member still holds the job (open appointment, still the one on it). */
CREATE OR REPLACE FUNCTION public._line_job_holds(p_appointment public.appointments, p_staff uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT p_staff IS NOT NULL
       AND p_appointment.status NOT IN ('COMPLETED', 'CANCELLED', 'NO_SHOW')
       AND public._line_job_staff(p_appointment.work_order) = p_staff;
$$;

/** The active app user behind a confirmed LINE link; NULL for anyone else. */
CREATE OR REPLACE FUNCTION public._line_job_actor(p_line_user_id text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT p.id
      FROM public.line_contacts c
      JOIN public.profiles p ON p.id = c.profile_id AND p.status = 'ACTIVE'
     WHERE c.line_user_id = p_line_user_id AND c.status = 'LINKED' AND NOT c.needs_review;
$$;

CREATE OR REPLACE FUNCTION public._line_member_name(p_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(NULLIF(btrim(p.display_name), ''), p.username) FROM public.profiles p WHERE p.id = p_id;
$$;

-- ----------------------------------------------------------------------------
-- 4. Dispatch (app)
-- ----------------------------------------------------------------------------
/** Staff a job can be sent to: active, not the owner, LINE linked, confirmed and reachable. */
CREATE OR REPLACE FUNCTION public.line_job_staff_list()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public._require_menu('appointments');
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.name)
          FROM (SELECT p.id, COALESCE(NULLIF(btrim(p.display_name), ''), p.username) AS name
                  FROM public.profiles p
                  JOIN public.line_contacts c ON c.profile_id = p.id
                 WHERE p.status = 'ACTIVE' AND p.role <> 'OWNER'
                   AND public._line_delivery_allowed(c, 'TASK', 'TASK_NEW')) x), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_task_create_job(
    p_task_id          uuid,
    p_staff_id         uuid,
    p_title            text,
    p_detail           text,
    p_appointment_id   uuid,
    p_messages         jsonb,
    p_idempotency_key  text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_contact  uuid;
    v_followed boolean;
    v_task     uuid;
    v_key      text;
    v_dup      uuid;
    v_a        public.appointments%ROWTYPE;
BEGIN
    PERFORM public._require_menu('appointments');
    IF p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 8 AND 120 THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023';
    END IF;
    v_key := 'T:' || auth.uid() || ':' || p_idempotency_key;
    SELECT task_id INTO v_dup FROM public.line_deliveries WHERE dedupe_key = v_key;
    IF v_dup IS NOT NULL THEN
        RETURN jsonb_build_object('task_id', v_dup, 'duplicate', true);
    END IF;
    IF NOT public._line_messages_valid(p_messages) OR p_task_id IS NULL
       OR position(p_task_id::text IN p_messages::text) = 0 THEN
        RAISE EXCEPTION 'LINE_MESSAGE_INVALID' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.line_tasks WHERE id = p_task_id) THEN
        RAISE EXCEPTION 'DUPLICATE: task id' USING ERRCODE = '23505';
    END IF;
    SELECT * INTO v_a FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;
    IF NOT FOUND OR v_a.status IN ('COMPLETED', 'CANCELLED', 'NO_SHOW') THEN
        RAISE EXCEPTION 'APPOINTMENT_NOT_EDITABLE' USING ERRCODE = '23514';
    END IF;
    IF public._line_job_staff(v_a.work_order) IS DISTINCT FROM p_staff_id THEN
        RAISE EXCEPTION 'STAFF_NOT_DISPATCHED' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_staff_id AND p.status = 'ACTIVE' AND p.role <> 'OWNER') THEN
        RAISE EXCEPTION 'MEMBER_NOT_ACTIVE' USING ERRCODE = '22023';
    END IF;
    SELECT id, followed INTO v_contact, v_followed FROM public.line_contacts
     WHERE profile_id = p_staff_id AND status = 'LINKED';
    IF v_contact IS NULL THEN
        RAISE EXCEPTION 'LINE_CONTACT_NOT_LINKED' USING ERRCODE = '22023';
    END IF;
    IF NOT v_followed THEN
        RAISE EXCEPTION 'LINE_CONTACT_UNREACHABLE' USING ERRCODE = '22023';
    END IF;
    -- A job has one staff member: an earlier open job task can no longer be accepted.
    UPDATE public.line_deliveries SET status = 'CANCELLED', last_error_code = 'TASK_CANCELLED', updated_at = now()
     WHERE status IN ('PENDING', 'FAILED')
       AND task_id IN (SELECT t.id FROM public.line_tasks t
                        WHERE t.appointment_id = p_appointment_id AND t.job AND t.status IN ('SENT', 'ACCEPTED'));
    UPDATE public.line_tasks
       SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = auth.uid(),
           cancel_reason = 'สั่งงานใหม่', updated_at = now()
     WHERE appointment_id = p_appointment_id AND job AND status IN ('SENT', 'ACCEPTED');

    INSERT INTO public.line_tasks (id, title, detail, assignee_id, job, bill_id, appointment_id, created_by)
    VALUES (p_task_id, btrim(p_title), NULLIF(btrim(COALESCE(p_detail, '')), ''), p_staff_id, true, v_a.bill_id, p_appointment_id, auth.uid())
    RETURNING id INTO v_task;
    INSERT INTO public.line_deliveries (contact_id, source_type, source_id, task_id, template_key, messages, dedupe_key, requested_by)
    VALUES (v_contact, 'TASK', v_task, v_task, 'TASK_NEW', p_messages, v_key, auth.uid());
    PERFORM public._audit('LINE_TASK_CREATE', 'LINE_TASK', v_task, NULL,
                          jsonb_build_object('assignee_id', p_staff_id, 'job', true, 'appointment_id', p_appointment_id),
                          NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('task_id', v_task, 'duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public._line_job_tasks_cancel(
    p_appointment_id uuid,
    p_keep_staff     uuid,
    p_reason         text,
    p_template       text,
    p_messages       jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_t        record;
    v_contact  uuid;
    v_followed boolean;
    v_n        integer := 0;
    v_sent     integer := 0;
BEGIN
    FOR v_t IN
        SELECT t.id, t.assignee_id FROM public.line_tasks t
         WHERE t.appointment_id = p_appointment_id AND t.job AND t.status IN ('SENT', 'ACCEPTED')
           AND (p_keep_staff IS NULL OR t.assignee_id IS DISTINCT FROM p_keep_staff)
         ORDER BY t.created_at
         FOR UPDATE OF t
    LOOP
        v_n := v_n + 1;
        UPDATE public.line_deliveries SET status = 'CANCELLED', last_error_code = 'TASK_CANCELLED', updated_at = now()
         WHERE task_id = v_t.id AND status IN ('PENDING', 'FAILED');
        UPDATE public.line_tasks
           SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = p_reason, updated_at = now()
         WHERE id = v_t.id;
        v_contact := NULL;
        SELECT id, followed INTO v_contact, v_followed FROM public.line_contacts
         WHERE profile_id = v_t.assignee_id AND status = 'LINKED';
        IF v_contact IS NOT NULL AND v_followed AND p_messages IS NOT NULL THEN
            INSERT INTO public.line_deliveries (contact_id, source_type, source_id, task_id, template_key, messages, dedupe_key, requested_by)
            VALUES (v_contact, 'TASK', v_t.id, v_t.id, p_template, p_messages, 'W:' || v_t.id, auth.uid())
            ON CONFLICT (dedupe_key) DO NOTHING;
            v_sent := v_sent + 1;
        END IF;
        PERFORM public._audit('LINE_TASK_WITHDRAW', 'LINE_TASK', v_t.id, NULL,
                              jsonb_build_object('assignee_id', v_t.assignee_id, 'appointment_id', p_appointment_id),
                              p_reason, NULL, false, NULL, NULL, 'LINE');
    END LOOP;
    RETURN jsonb_build_object('withdrawn', v_n, 'queued', v_sent, 'unreachable', v_n - v_sent);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_job_tasks_withdraw(p_appointment_id uuid, p_kind text, p_messages jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_a     public.appointments%ROWTYPE;
    v_staff uuid;
    v_name  text;
    v_by    text;
    v_r     jsonb;
BEGIN
    PERFORM public._require_menu('appointments');
    IF p_kind NOT IN ('REASSIGN', 'CANCEL', 'UNASSIGN') THEN
        RAISE EXCEPTION 'INVALID_KIND' USING ERRCODE = '22023';
    END IF;
    IF NOT public._line_messages_valid(p_messages) THEN
        RAISE EXCEPTION 'LINE_MESSAGE_INVALID' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_a FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;
    IF NOT FOUND
       OR (p_kind = 'CANCEL' AND v_a.status <> 'CANCELLED')
       OR (p_kind IN ('REASSIGN', 'UNASSIGN') AND v_a.status IN ('COMPLETED', 'CANCELLED', 'NO_SHOW')) THEN
        RAISE EXCEPTION 'APPOINTMENT_NOT_EDITABLE' USING ERRCODE = '23514';
    END IF;
    v_staff := public._line_job_staff(v_a.work_order);

    IF p_kind = 'UNASSIGN' THEN
        IF v_staff IS NULL THEN
            RAISE EXCEPTION 'APPOINTMENT_NOT_DISPATCHED' USING ERRCODE = '22023';
        END IF;
        v_r := public._line_job_tasks_cancel(p_appointment_id, NULL, 'ถอนงาน: ร้านถอนงานเพื่อสั่งใหม่', 'TASK_WITHDRAWN', p_messages);
        v_by := public._line_member_name(auth.uid());
        v_name := COALESCE(NULLIF(btrim(v_a.work_order -> 'staff' ->> 'name'), ''), public._line_member_name(v_staff), '-');
        UPDATE public.appointments a
           SET work_order = jsonb_set(COALESCE(a.work_order, '{}'::jsonb) - 'staff', '{events}',
                   (CASE WHEN jsonb_typeof(a.work_order -> 'events') = 'array' THEN a.work_order -> 'events' ELSE '[]'::jsonb END)
                   || jsonb_build_array(jsonb_build_object(
                       'id', gen_random_uuid(), 'stage', 'WITHDRAW', 'status', 'DONE', 'by', v_by,
                       'timestamp', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                       'note', 'ถอนงานจาก ' || v_name)))
         WHERE a.id = p_appointment_id;
        PERFORM public._audit('APPOINTMENT_UNASSIGN', 'APPOINTMENT', p_appointment_id,
                              jsonb_build_object('staff_id', v_staff), NULL, NULL, NULL);
        RETURN v_r;
    END IF;

    RETURN public._line_job_tasks_cancel(
        p_appointment_id,
        CASE WHEN p_kind = 'REASSIGN' THEN v_staff END,
        CASE WHEN p_kind = 'CANCEL' THEN 'ยกเลิกงาน' ELSE 'ถอนงาน: เปลี่ยนผู้รับผิดชอบ' END,
        CASE WHEN p_kind = 'CANCEL' THEN 'TASK_CANCELLED' ELSE 'TASK_WITHDRAWN' END,
        p_messages);
END;
$$;

CREATE OR REPLACE FUNCTION public.appointment_delete(p_appointment_id uuid, p_messages jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_a       public.appointments%ROWTYPE;
    v_history jsonb;
    v_r       jsonb;
    v_unlinked integer;
    v_notices  integer;
BEGIN
    PERFORM public._require_menu('appointments');
    IF p_messages IS NOT NULL AND NOT public._line_messages_valid(p_messages) THEN
        RAISE EXCEPTION 'LINE_MESSAGE_INVALID' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_a FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'APPOINTMENT_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    -- A delivery note is the bill's handover / stock record: never removed with a job.
    IF EXISTS (SELECT 1 FROM public.deliveries d WHERE d.appointment_id = p_appointment_id) THEN
        RAISE EXCEPTION 'APPOINTMENT_HAS_DELIVERY' USING ERRCODE = '23503';
    END IF;

    -- The staff member is told first; LINE task rows stay as history without the job.
    v_r := public._line_job_tasks_cancel(p_appointment_id, NULL, 'ยกเลิกงาน: ลบงาน', 'TASK_CANCELLED', p_messages);
    UPDATE public.line_tasks SET appointment_id = NULL, updated_at = now() WHERE appointment_id = p_appointment_id;
    GET DIAGNOSTICS v_unlinked = ROW_COUNT;
    UPDATE public.line_deliveries SET status = 'CANCELLED', last_error_code = 'APPOINTMENT_DELETED', updated_at = now()
     WHERE source_type = 'APPOINTMENT' AND source_id = p_appointment_id AND status IN ('PENDING', 'FAILED');

    -- Notices of this job only: ended (EXPIRED, out of every list) and their waiting LINE copies cancelled
    UPDATE public.notifications SET status = 'EXPIRED', expires_at = COALESCE(expires_at, now())
     WHERE entity_type = 'APPOINTMENT' AND entity_id = p_appointment_id AND status IN ('UNREAD', 'READ', 'HANDLED');
    GET DIAGNOSTICS v_notices = ROW_COUNT;
    UPDATE public.line_deliveries d SET status = 'CANCELLED', last_error_code = 'APPOINTMENT_DELETED', updated_at = now()
      FROM public.notifications n
     WHERE d.notification_id = n.id AND n.entity_type = 'APPOINTMENT' AND n.entity_id = p_appointment_id
       AND d.status IN ('PENDING', 'FAILED');

    SELECT COALESCE(jsonb_agg(to_jsonb(h) ORDER BY h.created_at), '[]'::jsonb) INTO v_history
      FROM public.appointment_history h WHERE h.appointment_id = p_appointment_id;
    PERFORM public._audit('APPOINTMENT_DELETE', 'APPOINTMENT', p_appointment_id,
                          jsonb_build_object('appointment', to_jsonb(v_a), 'history', v_history), NULL, NULL, NULL);

    PERFORM set_config('pos.appointment_delete_id', p_appointment_id::text, true);
    DELETE FROM public.appointment_history WHERE appointment_id = p_appointment_id;
    DELETE FROM public.appointments WHERE id = p_appointment_id;
    PERFORM set_config('pos.appointment_delete_id', '', true);

    RETURN v_r || jsonb_build_object('deleted', true, 'line_tasks_kept', v_unlinked, 'notices_ended', v_notices);
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. The staff member's LINE (server only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_task_progress(p_task_id uuid, p_stage text, p_stage_label text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_t     public.line_tasks%ROWTYPE;
    v_a     public.appointments%ROWTYPE;
    v_stage text := upper(btrim(COALESCE(p_stage, '')));
    v_label text := left(COALESCE(NULLIF(btrim(p_stage_label), ''), v_stage), 60);
    v_staff text;
    v_c     record;
BEGIN
    PERFORM public._line_require_server();
    SELECT * INTO v_t FROM public.line_tasks WHERE id = p_task_id;
    IF NOT FOUND OR v_t.appointment_id IS NULL THEN
        RETURN jsonb_build_object('customer', NULL);
    END IF;
    SELECT * INTO v_a FROM public.appointments WHERE id = v_t.appointment_id;
    v_staff := COALESCE(public._line_member_name(v_t.assignee_id), '-');
    PERFORM public._notify('JOB_STEP:' || p_task_id || ':' || v_stage, 'JOB_STEP', 'INFO', NULL, 'appointments',
                           'APPOINTMENT', v_a.id, v_label || ': ' || COALESCE(v_a.title, v_t.title),
                           'พนักงาน ' || v_staff || ' กด "' || v_label || '" ทาง LINE');
    IF NOT COALESCE((public._policy('line', '{}'::jsonb) -> 'customerStages' ->> v_stage)::boolean, false)
       OR v_a.customer_id IS NULL THEN
        RETURN jsonb_build_object('customer', NULL);
    END IF;
    SELECT c.id, cu.name INTO v_c
      FROM public.line_contacts c JOIN public.customers cu ON cu.id = c.customer_id
     WHERE c.customer_id = v_a.customer_id AND c.status = 'LINKED' AND c.followed;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('customer', NULL);
    END IF;
    RETURN jsonb_build_object(
        'customer', jsonb_build_object('contact_id', v_c.id, 'name', v_c.name),
        'appointment_id', v_a.id, 'title', COALESCE(v_a.title, v_t.title), 'staff_name', v_staff,
        'dedupe_key', 'JOB:' || p_task_id || ':' || v_stage);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_job_accept_overdue()
RETURNS TABLE (task_id uuid, contact_id uuid, title text, dedupe_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
    v_min integer := public._line_option_int('acceptTimeoutMinutes', 0, 0, 1440);
    v_row record;
BEGIN
    PERFORM public._line_require_server();
    IF v_min = 0 THEN
        RETURN;
    END IF;
    FOR v_row IN
        SELECT t.id, c.id AS contact_id, t.title, t.appointment_id, t.assignee_id
          FROM public.line_tasks t
          JOIN public.line_contacts c ON c.profile_id = t.assignee_id AND c.status = 'LINKED' AND c.followed
         WHERE t.status = 'SENT' AND t.job
           AND t.created_at < now() - make_interval(mins => v_min) AND t.created_at > now() - interval '1 day'
           AND NOT EXISTS (SELECT 1 FROM public.line_deliveries d WHERE d.dedupe_key = 'X:ACCEPT_LATE:' || t.id)
    LOOP
        PERFORM public._notify('ACCEPT_LATE:' || v_row.id, 'JOB_ACCEPT_LATE', 'WARNING', NULL, 'appointments',
                               'APPOINTMENT', COALESCE(v_row.appointment_id, v_row.id),
                               'พนักงานยังไม่รับงาน: ' || v_row.title,
                               'พนักงาน ' || COALESCE(public._line_member_name(v_row.assignee_id), '-')
                               || ' ยังไม่กดรับงานเกิน ' || v_min || ' นาที');
        task_id := v_row.id;
        contact_id := v_row.contact_id;
        title := v_row.title;
        dedupe_key := 'ACCEPT_LATE:' || v_row.id;
        RETURN NEXT;
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.line_job_detail(p_line_user_id text, p_task_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_t     public.line_tasks%ROWTYPE;
    v_a     public.appointments%ROWTYPE;
    v_actor uuid;
    v_c     public.customers%ROWTYPE;
    v_items jsonb;
BEGIN
    PERFORM public._line_require_server();
    IF public._line_user_blocked(p_line_user_id, 'WORK') THEN RETURN jsonb_build_object('result', 'SUSPENDED'); END IF;
    v_actor := public._line_job_actor(p_line_user_id);
    SELECT * INTO v_t FROM public.line_tasks WHERE id = p_task_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF NOT v_t.job OR v_actor IS NULL OR v_actor IS DISTINCT FROM v_t.assignee_id THEN
        RETURN jsonb_build_object('result', 'NOT_ASSIGNEE');
    END IF;
    SELECT * INTO v_a FROM public.appointments WHERE id = v_t.appointment_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF v_t.status = 'CANCELLED' OR NOT public._line_job_holds(v_a, v_actor) THEN
        RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
    END IF;
    IF v_a.customer_id IS NOT NULL THEN
        SELECT * INTO v_c FROM public.customers WHERE id = v_a.customer_id;
    END IF;
    IF v_a.bill_id IS NOT NULL THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object('name', l.product_name, 'qty', l.ordered_qty - COALESCE(l.cancelled_qty, 0),
                                                     'unit', l.unit_name) ORDER BY l.line_no), '[]'::jsonb)
          INTO v_items
          FROM public.bill_lines l
         WHERE l.bill_id = v_a.bill_id AND l.ordered_qty - COALESCE(l.cancelled_qty, 0) > 0;
    END IF;
    RETURN jsonb_build_object(
        'result', 'OK',
        'task', jsonb_build_object('id', v_t.id, 'title', v_t.title, 'detail', v_t.detail, 'status', v_t.status),
        'holds', public._line_job_holds(v_a, v_actor),
        'appointment', jsonb_build_object(
            'type', v_a.appointment_type,
            'start', v_a.start_datetime,
            'place', COALESCE(NULLIF(v_a.location, ''), v_c.address),
            'contact', COALESCE(NULLIF(v_a.contact_name, ''), v_c.name),
            'phone', COALESCE(NULLIF(v_a.contact_phone, ''), v_c.phone),
            'description', v_a.description),
        'items', COALESCE(v_items, '[]'::jsonb),
        'events', CASE WHEN jsonb_typeof(v_a.work_order -> 'events') = 'array' THEN v_a.work_order -> 'events' ELSE '[]'::jsonb END,
        'next_stage', public._work_order_next_job_stage(v_a.appointment_type, v_a.work_order -> 'events'));
END;
$$;

CREATE OR REPLACE FUNCTION public.line_task_postback(p_line_user_id text, p_task_id uuid, p_action text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_t     public.line_tasks%ROWTYPE;
    v_a     public.appointments%ROWTYPE;
    v_actor uuid;
BEGIN
    PERFORM public._line_require_server();
    IF public._line_user_blocked(p_line_user_id, 'WORK') THEN RETURN jsonb_build_object('result', 'SUSPENDED'); END IF;
    IF p_action NOT IN ('ACCEPT', 'DONE') THEN
        RETURN jsonb_build_object('result', 'INVALID_STATE');
    END IF;
    v_actor := public._line_job_actor(p_line_user_id);
    SELECT * INTO v_t FROM public.line_tasks WHERE id = p_task_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF v_actor IS NULL OR v_t.assignee_id IS DISTINCT FROM v_actor THEN
        PERFORM public._audit_line(NULL, 'LINE_TASK_POSTBACK', 'LINE_TASK', p_task_id,
                                   jsonb_build_object('reason', 'NOT_ASSIGNEE'), 'FAILED');
        RETURN jsonb_build_object('result', 'NOT_ASSIGNEE');
    END IF;

    IF v_t.job THEN
        IF p_action = 'DONE' OR v_t.status = 'CANCELLED' THEN
            RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
        END IF;
        SELECT * INTO v_a FROM public.appointments WHERE id = v_t.appointment_id FOR UPDATE;
        IF NOT FOUND OR NOT public._line_job_holds(v_a, v_actor) THEN
            PERFORM public._audit_line(v_actor, 'LINE_TASK_POSTBACK', 'LINE_TASK', p_task_id,
                                       jsonb_build_object('reason', 'NOT_HOLDER'), 'FAILED');
            RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
        END IF;
        IF v_t.status IN ('ACCEPTED', 'DONE') THEN
            RETURN jsonb_build_object('result', 'ALREADY', 'status', v_t.status,
                                      'next_stage', public._work_order_next_job_stage(v_a.appointment_type, v_a.work_order -> 'events'));
        END IF;
        UPDATE public.line_tasks SET status = 'ACCEPTED', accepted_at = COALESCE(accepted_at, now()), updated_at = now()
         WHERE id = p_task_id;
        PERFORM public._audit_line(v_actor, 'LINE_TASK_ACCEPT', 'LINE_TASK', p_task_id, jsonb_build_object('from', v_t.status));
        -- รับงาน of the current dispatch: appended once, earlier steps are never rewritten
        IF NOT ('ACCEPT' = ANY (public._work_order_run_done(v_a.work_order -> 'events'))) THEN
            UPDATE public.appointments a
               SET work_order = jsonb_set(COALESCE(a.work_order, '{}'::jsonb), '{events}',
                       (CASE WHEN jsonb_typeof(a.work_order -> 'events') = 'array' THEN a.work_order -> 'events' ELSE '[]'::jsonb END)
                       || jsonb_build_array(jsonb_build_object(
                           'id', gen_random_uuid(), 'stage', 'ACCEPT', 'status', 'DONE',
                           'by', COALESCE(public._line_member_name(v_actor), '-') || ' (LINE)',
                           'timestamp', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                           'note', 'รับงานทาง LINE')))
             WHERE a.id = v_a.id
            RETURNING * INTO v_a;
        END IF;
        RETURN jsonb_build_object('result', 'ACCEPTED',
                                  'next_stage', public._work_order_next_job_stage(v_a.appointment_type, v_a.work_order -> 'events'));
    END IF;

    -- Quick task (สั่งงานด่วน): รับงาน / เสร็จแล้ว
    IF (p_action = 'ACCEPT' AND v_t.status IN ('ACCEPTED', 'DONE')) OR (p_action = 'DONE' AND v_t.status = 'DONE') THEN
        RETURN jsonb_build_object('result', 'ALREADY', 'status', v_t.status);
    END IF;
    IF v_t.status = 'CANCELLED' THEN
        RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
    END IF;
    UPDATE public.line_tasks
       SET status = CASE WHEN p_action = 'ACCEPT' THEN 'ACCEPTED' ELSE 'DONE' END,
           accepted_at = COALESCE(accepted_at, now()),
           done_at = CASE WHEN p_action = 'DONE' THEN now() ELSE done_at END,
           updated_at = now()
     WHERE id = p_task_id;
    PERFORM public._audit_line(v_actor, CASE WHEN p_action = 'ACCEPT' THEN 'LINE_TASK_ACCEPT' ELSE 'LINE_TASK_DONE' END,
                               'LINE_TASK', p_task_id, jsonb_build_object('from', v_t.status));
    RETURN jsonb_build_object('result', CASE WHEN p_action = 'ACCEPT' THEN 'ACCEPTED' ELSE 'DONE' END);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_task_step(
    p_line_user_id text,
    p_task_id uuid,
    p_stage text,
    p_note text DEFAULT NULL,
    p_photos text[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_t      public.line_tasks%ROWTYPE;
    v_a      public.appointments%ROWTYPE;
    v_actor  uuid;
    v_stage  text := upper(btrim(COALESCE(p_stage, '')));
    v_next   text;
    v_note   text := NULLIF(btrim(COALESCE(p_note, '')), '');
    v_photos text[] := COALESCE(p_photos, ARRAY[]::text[]);
    v_photo  text;
    v_event  jsonb;
BEGIN
    PERFORM public._line_require_server();
    IF public._line_user_blocked(p_line_user_id, 'WORK') THEN RETURN jsonb_build_object('result', 'SUSPENDED'); END IF;
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    IF cardinality(v_photos) > 3 THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    FOREACH v_photo IN ARRAY v_photos LOOP
        IF v_photo IS NULL OR v_photo !~ ('^' || p_task_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$') THEN
            RETURN jsonb_build_object('result', 'INVALID_INPUT');
        END IF;
    END LOOP;

    v_actor := public._line_job_actor(p_line_user_id);
    SELECT * INTO v_t FROM public.line_tasks WHERE id = p_task_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF NOT v_t.job OR v_actor IS NULL OR v_actor IS DISTINCT FROM v_t.assignee_id THEN
        PERFORM public._audit_line(NULL, 'LINE_TASK_STEP', 'LINE_TASK', p_task_id,
                                   jsonb_build_object('reason', 'NOT_ASSIGNEE', 'stage', v_stage), 'FAILED');
        RETURN jsonb_build_object('result', 'NOT_ASSIGNEE');
    END IF;
    IF v_t.status = 'CANCELLED' THEN
        RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
    END IF;
    SELECT * INTO v_a FROM public.appointments WHERE id = v_t.appointment_id FOR UPDATE;
    IF NOT FOUND OR NOT public._line_job_holds(v_a, v_actor) THEN
        PERFORM public._audit_line(v_actor, 'LINE_TASK_STEP', 'LINE_TASK', p_task_id,
                                   jsonb_build_object('reason', 'NOT_HOLDER', 'stage', v_stage), 'FAILED');
        RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
    END IF;
    IF v_t.status = 'SENT' THEN
        RETURN jsonb_build_object('result', 'NOT_ACCEPTED');
    END IF;
    v_next := public._work_order_next_job_stage(v_a.appointment_type, v_a.work_order -> 'events');
    IF v_stage = ANY (public._work_order_run_done(v_a.work_order -> 'events')) THEN
        RETURN jsonb_build_object('result', 'ALREADY', 'stage', v_stage, 'next_stage', v_next);
    END IF;
    IF v_next IS NULL OR v_stage IS DISTINCT FROM v_next THEN
        RETURN jsonb_build_object('result', 'OUT_OF_ORDER', 'stage', v_stage, 'next_stage', v_next);
    END IF;

    v_event := jsonb_build_object(
        'id', gen_random_uuid(), 'stage', v_stage, 'status', 'DONE',
        'by', COALESCE(public._line_member_name(v_actor), '-') || ' (LINE)',
        'timestamp', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'note', COALESCE(v_note, 'อัปเดตทาง LINE'));
    IF cardinality(v_photos) > 0 THEN
        v_event := v_event || jsonb_build_object('photos', to_jsonb(v_photos));
    END IF;

    UPDATE public.appointments a
       SET work_order = jsonb_set(COALESCE(a.work_order, '{}'::jsonb), '{events}',
               (CASE WHEN jsonb_typeof(a.work_order -> 'events') = 'array' THEN a.work_order -> 'events' ELSE '[]'::jsonb END)
               || jsonb_build_array(v_event))
     WHERE a.id = v_a.id
    RETURNING * INTO v_a;
    v_next := public._work_order_next_job_stage(v_a.appointment_type, v_a.work_order -> 'events');
    IF v_next IS NULL THEN
        UPDATE public.line_tasks SET status = 'DONE', done_at = now(), updated_at = now() WHERE id = p_task_id;
    END IF;
    PERFORM public._audit_line(v_actor, 'LINE_TASK_STEP', 'LINE_TASK', p_task_id,
                               jsonb_build_object('stage', v_stage, 'appointment_id', v_a.id,
                                                  'note', v_note, 'photos', cardinality(v_photos)));
    RETURN jsonb_build_object('result', 'STEP_DONE', 'stage', v_stage, 'next_stage', v_next);
END;
$function$;

-- ----------------------------------------------------------------------------
-- 6. Quick tasks (สั่งงานด่วน) list: every task that is not a job
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_tasks_list(p_status text DEFAULT NULL, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_status text := CASE WHEN p_status IN ('SENT', 'ACCEPTED', 'DONE', 'ISSUE', 'CANCELLED') THEN p_status END;
BEGIN
    PERFORM public._require_active_member();
    RETURN jsonb_build_object(
        'counts', (SELECT jsonb_build_object(
                       'ALL', count(*),
                       'SENT', count(*) FILTER (WHERE t.status = 'SENT'),
                       'ACCEPTED', count(*) FILTER (WHERE t.status = 'ACCEPTED'),
                       'DONE', count(*) FILTER (WHERE t.status = 'DONE'),
                       'ISSUE', count(*) FILTER (WHERE t.status = 'ISSUE'),
                       'CANCELLED', count(*) FILTER (WHERE t.status = 'CANCELLED'))
                     FROM public.line_tasks t WHERE NOT t.job),
        'rows', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', x.id, 'title', x.title, 'detail', x.detail, 'status', x.status, 'issue_note', x.issue_note,
                       'assignee', COALESCE(NULLIF(pa.display_name, ''), pa.username), 'bill_id', x.bill_id, 'bill_no', b.bill_no,
                       'created_at', x.created_at, 'accepted_at', x.accepted_at, 'done_at', x.done_at, 'issue_at', x.issue_at,
                       'cancelled_at', x.cancelled_at, 'created_by', COALESCE(NULLIF(pc.display_name, ''), pc.username),
                       'delivery', (SELECT d.status FROM public.line_deliveries d WHERE d.task_id = x.id AND d.template_key = 'TASK_NEW'
                                     ORDER BY d.created_at LIMIT 1)) ORDER BY x.created_at DESC)
              FROM (SELECT * FROM public.line_tasks t
                     WHERE NOT t.job AND (v_status IS NULL OR t.status = v_status)
                     ORDER BY t.created_at DESC
                     LIMIT least(greatest(COALESCE(p_limit, 25), 1), 100) OFFSET greatest(COALESCE(p_offset, 0), 0)) x
              LEFT JOIN public.profiles pa ON pa.id = x.assignee_id
              LEFT JOIN public.profiles pc ON pc.id = x.created_by
              LEFT JOIN public.bills b ON b.id = x.bill_id), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.line_task_set_status(p_task_id uuid, p_status text, p_note text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_t    public.line_tasks%ROWTYPE;
    v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
    PERFORM public._require_active_member();
    IF p_status IS NULL OR p_status NOT IN ('SENT', 'ACCEPTED', 'DONE', 'ISSUE') OR length(COALESCE(v_note, '')) > 500 THEN
        RAISE EXCEPTION 'LINE_TASK_STATUS_INVALID' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_t FROM public.line_tasks WHERE id = p_task_id AND NOT job FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'LINE_TASK_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    IF v_t.status = 'CANCELLED' THEN
        RAISE EXCEPTION 'LINE_TASK_CLOSED' USING ERRCODE = '22023';
    END IF;
    IF v_t.status = p_status AND p_status <> 'ISSUE' THEN
        RETURN jsonb_build_object('task_id', v_t.id, 'status', v_t.status, 'changed', false);
    END IF;
    UPDATE public.line_tasks
       SET status = p_status,
           accepted_at = CASE WHEN p_status = 'SENT' THEN NULL
                              WHEN p_status IN ('ACCEPTED', 'DONE') THEN COALESCE(accepted_at, now()) ELSE accepted_at END,
           done_at = CASE WHEN p_status = 'DONE' THEN COALESCE(done_at, now()) END,
           issue_note = CASE WHEN p_status = 'ISSUE' THEN v_note ELSE issue_note END,
           issue_at = CASE WHEN p_status = 'ISSUE' THEN now() ELSE issue_at END,
           updated_at = now()
     WHERE id = v_t.id;
    PERFORM public._audit('LINE_TASK_STATUS', 'LINE_TASK', v_t.id, jsonb_build_object('status', v_t.status),
                          jsonb_build_object('status', p_status, 'note', v_note), NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('task_id', v_t.id, 'status', p_status, 'changed', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Chat menus: staff and owner only
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_menu_staff_jobs(p_line_user_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v       public.line_contacts%ROWTYPE;
    v_today date := public._local_date(now());
BEGIN
    PERFORM public._line_require_server();
    v := public._line_menu_contact(p_line_user_id, ARRAY['STAFF', 'OWNER']);
    IF v.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_ALLOWED');
    END IF;
    RETURN jsonb_build_object(
        'result', 'OK',
        'date', v_today,
        'queue', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', x.id, 'type', x.appointment_type, 'title', x.title, 'start', x.start_datetime, 'status', x.status,
                       'place', x.location, 'contact', COALESCE(NULLIF(btrim(x.contact_name), ''), x.customer_name),
                       'phone', COALESCE(NULLIF(btrim(x.contact_phone), ''), x.customer_phone), 'bill_no', x.bill_no) ORDER BY x.start_datetime)
              FROM (SELECT a.*, cu.name AS customer_name, cu.phone AS customer_phone, b.bill_no
                      FROM public.appointments a
                      LEFT JOIN public.customers cu ON cu.id = a.customer_id
                      LEFT JOIN public.bills b ON b.id = a.bill_id
                     WHERE a.appointment_type IN ('DELIVERY', 'PICKUP', 'RETURN')
                       AND a.status IN ('SCHEDULED', 'CONFIRMED', 'IN_PROGRESS')
                       AND public._local_date(a.start_datetime) = v_today
                     ORDER BY a.start_datetime
                     LIMIT 10) x), '[]'::jsonb),
        'tasks', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', t.id, 'title', t.title, 'status', t.status, 'appointment_id', t.appointment_id,
                       'job', t.job, 'bill_no', b.bill_no) ORDER BY t.created_at)
              FROM (SELECT * FROM public.line_tasks t
                     WHERE t.status IN ('SENT', 'ACCEPTED', 'ISSUE') AND t.assignee_id = v.profile_id
                     ORDER BY t.created_at
                     LIMIT 10) t
              LEFT JOIN public.bills b ON b.id = t.bill_id), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.line_menu_stock(p_line_user_id text, p_category uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v public.line_contacts%ROWTYPE;
    v_cat public.product_categories%ROWTYPE;
BEGIN
    PERFORM public._line_require_server();
    v := public._line_menu_contact(p_line_user_id, ARRAY['STAFF', 'OWNER']);
    IF v.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_ALLOWED');
    END IF;
    IF p_category IS NULL THEN
        RETURN jsonb_build_object('result', 'OK', 'categories', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'count', x.n) ORDER BY x.name)
              FROM (SELECT pc.id, pc.name, count(pr.id) AS n
                      FROM public.product_categories pc
                      JOIN public.products pr ON pr.category_id = pc.id AND pr.active
                     WHERE pc.active
                     GROUP BY pc.id, pc.name
                     ORDER BY pc.name
                     LIMIT 12) x), '[]'::jsonb));
    END IF;
    SELECT * INTO v_cat FROM public.product_categories pc WHERE pc.id = p_category AND pc.active;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    RETURN jsonb_build_object(
        'result', 'OK',
        'category', jsonb_build_object('id', v_cat.id, 'name', v_cat.name),
        'total', (SELECT count(*) FROM public.products pr WHERE pr.category_id = v_cat.id AND pr.active),
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'name', x.name, 'unit', x.unit, 'available', x.available, 'rented', x.rented, 'reserved', x.reserved) ORDER BY x.name)
              FROM (SELECT pr.name, u.name AS unit,
                           COALESCE(sum(sb.quantity) FILTER (WHERE sb.stock_state = 'AVAILABLE'), 0) AS available,
                           COALESCE(sum(sb.quantity) FILTER (WHERE sb.stock_state = 'RENTED_OUT'), 0) AS rented,
                           COALESCE(sum(sb.quantity) FILTER (WHERE sb.stock_state = 'RESERVED'), 0) AS reserved
                      FROM public.products pr
                      LEFT JOIN public.units u ON u.id = pr.unit_id
                      LEFT JOIN public.stock_balances sb ON sb.product_id = pr.id
                     WHERE pr.category_id = v_cat.id AND pr.active
                     GROUP BY pr.id, pr.name, u.name
                     ORDER BY pr.name
                     LIMIT 30) x), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public._line_rich_menu_kind(c public.line_contacts)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT CASE
        WHEN public._line_scope_blocked(c.id, 'ALL') THEN 'GENERAL'
        WHEN c.status = 'LINKED' AND NOT c.needs_review AND c.customer_id IS NOT NULL THEN 'CUSTOMER'
        WHEN c.status = 'LINKED' AND NOT c.needs_review AND c.profile_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = c.profile_id AND p.role = 'OWNER' AND p.status = 'ACTIVE') THEN 'OWNER'
        WHEN c.status = 'LINKED' AND NOT c.needs_review AND c.profile_id IS NOT NULL THEN 'STAFF'
        ELSE 'GENERAL'
    END;
$$;

CREATE OR REPLACE FUNCTION public.line_rich_menu_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public._require_owner();
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                   'kind', k.kind,
                   'published_at', m.published_at,
                   'people', (SELECT count(*) FROM public.line_contacts c WHERE c.followed AND public._line_rich_menu_kind(c) = k.kind),
                   'on_menu', (SELECT count(*) FROM public.line_contacts c WHERE c.followed AND c.rich_menu_kind = k.kind)) ORDER BY k.ord)
          FROM (VALUES ('GENERAL', 1), ('CUSTOMER', 2), ('STAFF', 3), ('OWNER', 4)) AS k(kind, ord)
          LEFT JOIN public.line_rich_menus m ON m.kind = k.kind), '[]'::jsonb);
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Message texts: JOB_ACCEPT_REMINDER (was DRIVER_ACCEPT_REMINDER), {พนักงาน} (was {คนขับ})
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._line_template_vars(p_key text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT CASE p_key
        WHEN 'LINK_SUCCESS'             THEN ARRAY['ชื่อ', 'ชื่อร้าน']
        WHEN 'LINK_INVALID'             THEN ARRAY[]::text[]
        WHEN 'LINK_EXPIRED'             THEN ARRAY[]::text[]
        WHEN 'LINK_LOCKED'              THEN ARRAY[]::text[]
        WHEN 'LINK_TAKEN'               THEN ARRAY[]::text[]
        WHEN 'REGISTER_WELCOME'         THEN ARRAY['ชื่อร้าน']
        WHEN 'REGISTER_RETRY'           THEN ARRAY[]::text[]
        WHEN 'REGISTER_PHONE_TAKEN'     THEN ARRAY[]::text[]
        WHEN 'REGISTER_PENDING'         THEN ARRAY[]::text[]
        WHEN 'REGISTER_HOWTO'           THEN ARRAY[]::text[]
        WHEN 'REGISTER_APPROVED'        THEN ARRAY['ชื่อ', 'ชื่อร้าน']
        WHEN 'REGISTER_REJECTED'        THEN ARRAY['ชื่อร้าน', 'เบอร์โทรร้าน']
        WHEN 'REGISTER_NEED_INFO'       THEN ARRAY['ข้อความจากร้าน', 'ชื่อร้าน']
        WHEN 'SHOP_INFO'                THEN ARRAY['ชื่อร้าน', 'เบอร์โทรร้าน']
        WHEN 'CONTACT_SHOP'             THEN ARRAY['ชื่อร้าน', 'เบอร์โทรร้าน']
        WHEN 'PRICE_INQUIRY_REPLY'      THEN ARRAY['รายการ']
        WHEN 'PREORDER_INQUIRY_REPLY'   THEN ARRAY['รายการ']
        WHEN 'CATALOG_INTRO'            THEN ARRAY[]::text[]
        WHEN 'CATALOG_ITEMS_INTRO'      THEN ARRAY['หมวด']
        WHEN 'CATALOG_EMPTY'            THEN ARRAY['เบอร์โทรร้าน']
        WHEN 'TEST'                     THEN ARRAY['ชื่อร้าน']
        WHEN 'STAFF_NOTICE'             THEN ARRAY['หัวข้อ', 'รายละเอียด']
        WHEN 'TASK_NEW'                 THEN ARRAY['ผู้สั่ง', 'เรื่อง']
        WHEN 'TASK_ACCEPTED'            THEN ARRAY['เรื่อง']
        WHEN 'TASK_DONE'                THEN ARRAY['เรื่อง']
        WHEN 'TASK_NOT_ALLOWED'         THEN ARRAY[]::text[]
        WHEN 'TASK_STEP_DONE'           THEN ARRAY['ขั้นตอน', 'เรื่อง']
        WHEN 'TASK_ACCEPT_FIRST'        THEN ARRAY[]::text[]
        WHEN 'TASK_WITHDRAWN'           THEN ARRAY['เรื่อง']
        WHEN 'TASK_CANCELLED'           THEN ARRAY['เรื่อง', 'เหตุผล']
        WHEN 'JOB_ACCEPT_REMINDER'      THEN ARRAY['เรื่อง']
        WHEN 'CUSTOMER_RETURN_REMINDER' THEN ARRAY['ชื่อลูกค้า', 'เลขบิล', 'วันคืน', 'ยอดค้าง', 'ชื่อร้าน']
        WHEN 'CUSTOMER_DUE_TODAY'       THEN ARRAY['ชื่อลูกค้า', 'เลขบิล', 'วันคืน', 'ยอดค้าง', 'ชื่อร้าน']
        WHEN 'CUSTOMER_OVERDUE'         THEN ARRAY['ชื่อลูกค้า', 'เลขบิล', 'วันคืน', 'ยอดค้าง', 'ชื่อร้าน']
        WHEN 'CUSTOMER_PAYMENT_DUE'     THEN ARRAY['ชื่อลูกค้า', 'เลขบิล', 'วันครบ', 'ยอดค้าง', 'ชื่อร้าน']
        WHEN 'CUSTOMER_APPOINTMENT'     THEN ARRAY['ชื่อลูกค้า', 'เรื่อง', 'วันนัด', 'ชื่อร้าน']
        WHEN 'CUSTOMER_JOB_STEP'        THEN ARRAY['ชื่อลูกค้า', 'เรื่อง', 'ขั้นตอน', 'พนักงาน', 'ชื่อร้าน']
        WHEN 'SLIP_OWNER_NEW'           THEN ARRAY['ชื่อลูกค้า', 'เลขบิล', 'ยอดเงิน']
        WHEN 'SLIP_APPROVED'            THEN ARRAY['เลขบิล', 'ยอดเงิน', 'ยอดค้าง', 'ชื่อร้าน']
        WHEN 'SLIP_REJECTED'            THEN ARRAY['เลขบิล', 'เหตุผล', 'ชื่อร้าน']
        WHEN 'OWNER_SUMMARY'            THEN ARRAY['วันที่', 'รายรับรวม', 'รายรับแยกช่องทาง', 'บิลใหม่', 'ยอดค้างรวม']
        WHEN 'OWNER_TASK_SENT'          THEN ARRAY['ชื่อพนักงาน', 'เรื่อง']
        WHEN 'OWNER_COMMAND_HELP'       THEN ARRAY[]::text[]
        WHEN 'OWNER_COMMAND_FAILED'     THEN ARRAY['เหตุผล']
        WHEN 'RETURN_REQUEST_REPLY'     THEN ARRAY[]::text[]
        WHEN 'RETURN_REQUEST_OWNER'     THEN ARRAY['ชื่อลูกค้า', 'เลขบิล']
        WHEN 'RETURN_REQUEST_NO_BILL'   THEN ARRAY['ชื่อร้าน', 'เบอร์โทรร้าน']
        WHEN 'OWNER_ORDER_HOWTO'        THEN ARRAY[]::text[]
        WHEN 'MENU_NOTHING'             THEN ARRAY[]::text[]
        WHEN 'MENU_NOT_ALLOWED'         THEN ARRAY[]::text[]
    END;
$$;

-- ----------------------------------------------------------------------------
-- 9. LINE links: staff and customers only
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_liff_bind(
    p_line_user_id  text,
    p_display_name  text,
    p_code          text,
    p_typed_name    text,
    p_typed_phone   text,
    p_line_handle   text,
    p_is_friend     boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_k       public.line_link_codes%ROWTYPE;
    v_res     jsonb;
    v_known   text;
    v_phone   text;
    v_review  boolean := false;
    v_contact uuid;
    v_name    text := left(btrim(COALESCE(p_typed_name, '')), 200);
    v_tphone  text := left(regexp_replace(COALESCE(p_typed_phone, ''), '[^0-9]', '', 'g'), 30);
BEGIN
    PERFORM public._line_require_server();
    IF p_line_user_id IS NULL OR p_line_user_id !~ '^U[0-9a-f]{32}$' THEN
        RAISE EXCEPTION 'LINE_USER_INVALID' USING ERRCODE = '22023';
    END IF;
    IF v_name = '' THEN
        RETURN jsonb_build_object('result', 'NAME_REQUIRED');
    END IF;
    SELECT * INTO v_k FROM public.line_link_codes
     WHERE code_hash = public._line_code_hash(upper(btrim(COALESCE(p_code, '')))) AND used_at IS NULL AND revoked_at IS NULL;
    IF FOUND AND v_k.purpose = 'CUSTOMER' AND v_tphone = '' THEN
        RETURN jsonb_build_object('result', 'PHONE_REQUIRED');
    END IF;

    INSERT INTO public.line_contacts (line_user_id, display_name, followed, last_event_at)
    VALUES (p_line_user_id, left(p_display_name, 200), COALESCE(p_is_friend, false), now())
    ON CONFLICT (line_user_id) DO UPDATE
       SET display_name = COALESCE(left(EXCLUDED.display_name, 200), public.line_contacts.display_name),
           followed = COALESCE(p_is_friend, public.line_contacts.followed),
           updated_at = now()
    RETURNING id INTO v_contact;

    v_res := public.line_link_code_consume(p_line_user_id, upper(btrim(COALESCE(p_code, ''))));
    IF v_res ->> 'result' NOT IN ('LINKED_STAFF', 'LINKED_CUSTOMER') THEN
        RETURN v_res;
    END IF;

    IF v_k.purpose = 'STAFF' THEN
        SELECT concat_ws(' ', p.first_name, p.last_name, p.display_name, p.username) INTO v_known
          FROM public.profiles p WHERE p.id = v_k.profile_id;
    ELSE
        SELECT c.name, regexp_replace(c.phone, '[^0-9]', '', 'g') INTO v_known, v_phone
          FROM public.customers c WHERE c.id = v_k.customer_id;
        v_review := right(v_tphone, 9) IS DISTINCT FROM right(COALESCE(v_phone, ''), 9);
    END IF;
    v_review := v_review OR NOT public._line_name_matches(v_name, COALESCE(v_known, ''));

    UPDATE public.line_contacts
       SET typed_name = v_name,
           typed_phone = NULLIF(v_tphone, ''),
           line_handle = NULLIF(left(btrim(COALESCE(p_line_handle, '')), 60), ''),
           -- A customer's link always waits for the shop (owner 2026-11-11)
           needs_review = v_review OR v_k.purpose = 'CUSTOMER',
           updated_at = now()
     WHERE id = v_contact;
    IF v_review THEN
        PERFORM public._notify('LINE_REVIEW:' || v_contact || ':' || extract(epoch FROM now())::bigint,
                               'LINE_LINKED', 'WARNING', v_k.created_by, NULL, 'LINE_CONTACT', v_contact,
                               'ตรวจการผูก LINE',
                               'ข้อมูลที่กรอก (' || v_name || COALESCE(' ' || NULLIF(v_tphone, ''), '')
                               || ') ไม่ตรงกับ ' || COALESCE(v_known, '-')
                               || ' ตรวจที่ ตั้งค่า › LINE แล้วกดยืนยันหรือยกเลิกการผูก');
    END IF;
    RETURN v_res || jsonb_build_object('needs_review', v_review OR v_k.purpose = 'CUSTOMER', 'kind', v_k.purpose);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_people_counts()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public._require_active_member();
    RETURN (
        SELECT jsonb_build_object(
            'all',       count(*),
            'unreg',     count(*) FILTER (WHERE public._line_people_in_view('UNREG', c)),
            'pending',   count(*) FILTER (WHERE public._line_people_in_view('PENDING', c)),
            'needinfo',  count(*) FILTER (WHERE public._line_people_in_view('NEEDINFO', c)),
            'customers', count(*) FILTER (WHERE public._line_people_in_view('CUSTOMERS', c)),
            'staff',     count(*) FILTER (WHERE public._line_people_in_view('STAFF', c)),
            'general',   count(*) FILTER (WHERE public._line_people_in_view('GENERAL', c)),
            'rejected',  count(*) FILTER (WHERE public._line_people_in_view('REJECTED', c)),
            'unlinked',  count(*) FILTER (WHERE public._line_people_in_view('UNLINKED', c)),
            'blocked',   count(*) FILTER (WHERE public._line_people_in_view('BLOCKED', c)))
          FROM public.line_contacts c);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_codes_list(p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public._require_owner();
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'id', k.id, 'purpose', k.purpose,
            'target', COALESCE(cu.name, NULLIF(pr.display_name, ''), pr.username),
            'created_at', k.created_at, 'expires_at', k.expires_at, 'used_at', k.used_at, 'revoked_at', k.revoked_at,
            'state', CASE WHEN k.used_at IS NOT NULL THEN 'USED' WHEN k.revoked_at IS NOT NULL THEN 'REVOKED'
                          WHEN k.expires_at <= now() THEN 'EXPIRED' ELSE 'OPEN' END,
            'created_by', COALESCE(NULLIF(cb.display_name, ''), cb.username)) ORDER BY k.created_at DESC)
          FROM (SELECT * FROM public.line_link_codes ORDER BY created_at DESC LIMIT least(greatest(COALESCE(p_limit, 50), 1), 100)) k
          LEFT JOIN public.customers cu ON cu.id = k.customer_id
          LEFT JOIN public.profiles pr ON pr.id = k.profile_id
          LEFT JOIN public.profiles cb ON cb.id = k.created_by), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public._line_people_in_view(p_view text, c public.line_contacts)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT CASE p_view
        WHEN 'ALL'       THEN true
        WHEN 'UNREG'     THEN c.status = 'UNLINKED' AND c.followed AND c.unlinked_at IS NULL
                              AND COALESCE(c.register_status, 'WAITING') = 'WAITING'
        WHEN 'PENDING'   THEN c.status = 'UNLINKED' AND c.register_status IN ('PENDING', 'PHONE_TAKEN', 'DUPLICATE')
        WHEN 'NEEDINFO'  THEN c.status = 'UNLINKED' AND c.register_status = 'NEED_INFO'
        WHEN 'CUSTOMERS' THEN c.status = 'LINKED' AND c.customer_id IS NOT NULL
        WHEN 'STAFF'     THEN c.status = 'LINKED' AND c.profile_id IS NOT NULL
        WHEN 'GENERAL'   THEN c.status = 'UNLINKED' AND c.followed AND c.register_status IS DISTINCT FROM 'REJECTED'
        WHEN 'REJECTED'  THEN c.status = 'UNLINKED' AND c.register_status = 'REJECTED'
        WHEN 'UNLINKED'  THEN c.status = 'UNLINKED' AND c.unlinked_at IS NOT NULL
        WHEN 'BLOCKED'   THEN NOT c.followed AND c.followed_at IS NOT NULL
        ELSE false
    END;
$$;

CREATE OR REPLACE FUNCTION public.line_invite_create(p_kind text, p_target text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ttl      integer := public._line_option_int('linkInviteTtlHours', 72, 1, 720);
    v_exp      timestamptz := now() + make_interval(hours => v_ttl);
    v_profile  uuid;
    v_customer uuid;
    v_code     text;
    v_id       uuid;
    v_try      integer := 0;
BEGIN
    IF p_kind = 'STAFF' THEN
        PERFORM public._require_owner();
        v_profile := p_target::uuid;
        IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_profile AND p.status = 'ACTIVE') THEN
            RAISE EXCEPTION 'MEMBER_NOT_ACTIVE' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.profile_id = v_profile AND x.status = 'LINKED') THEN
            RAISE EXCEPTION 'LINE_MEMBER_ALREADY_LINKED' USING ERRCODE = '22023';
        END IF;
    ELSIF p_kind = 'CUSTOMER' THEN
        PERFORM public._require_owner();
        v_customer := p_target::uuid;
        IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = v_customer AND c.active) THEN
            RAISE EXCEPTION 'CUSTOMER_INACTIVE' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.customer_id = v_customer AND x.status = 'LINKED') THEN
            RAISE EXCEPTION 'LINE_CUSTOMER_ALREADY_LINKED' USING ERRCODE = '22023';
        END IF;
    ELSE
        RAISE EXCEPTION 'INVALID_KIND' USING ERRCODE = '22023';
    END IF;

    UPDATE public.line_link_codes SET revoked_at = now()
     WHERE used_at IS NULL AND revoked_at IS NULL
       AND ((v_profile IS NOT NULL AND profile_id = v_profile)
            OR (v_customer IS NOT NULL AND customer_id = v_customer));
    LOOP
        v_try := v_try + 1;
        SELECT 'LINK-' || string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (get_byte(b.r, i) % 32) + 1, 1), '' ORDER BY i)
          INTO v_code
          FROM (SELECT extensions.gen_random_bytes(10) AS r) b, generate_series(0, 9) AS i;
        BEGIN
            INSERT INTO public.line_link_codes (purpose, profile_id, customer_id, code_hash, expires_at, created_by, via)
            VALUES (p_kind, v_profile, v_customer, public._line_code_hash(v_code), v_exp, auth.uid(), 'INVITE')
            RETURNING id INTO v_id;
            EXIT;
        EXCEPTION WHEN unique_violation THEN
            IF v_try >= 5 THEN
                RAISE EXCEPTION 'LINE_CODE_BUSY: try again' USING ERRCODE = '40001';
            END IF;
        END;
    END LOOP;
    PERFORM public._audit('LINE_INVITE_CREATE', 'LINE_LINK_CODE', v_id, NULL,
                          jsonb_build_object('kind', p_kind, 'target', p_target, 'expires_at', v_exp),
                          NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('code', v_code, 'expires_at', v_exp);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_contact_unlink(p_contact_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c       public.line_contacts%ROWTYPE;
    v_reason  text;
BEGIN
    PERFORM public._require_owner();
    SELECT * INTO v_c FROM public.line_contacts WHERE id = p_contact_id FOR UPDATE;
    IF NOT FOUND OR v_c.status <> 'LINKED' THEN
        RAISE EXCEPTION 'LINE_CONTACT_NOT_LINKED' USING ERRCODE = 'P0002';
    END IF;
    v_reason := public._require_reason(p_reason);
    UPDATE public.line_contacts
       SET status = 'UNLINKED', profile_id = NULL, customer_id = NULL,
           unlinked_at = now(), unlinked_by = auth.uid(), unlink_reason = v_reason, updated_at = now()
     WHERE id = p_contact_id;
    -- Nothing still queued may reach a person who is no longer linked.
    UPDATE public.line_deliveries SET status = 'CANCELLED', last_error_code = 'UNLINKED', updated_at = now()
     WHERE contact_id = p_contact_id AND status IN ('PENDING', 'FAILED');
    PERFORM public._audit('LINE_UNLINK', CASE WHEN v_c.profile_id IS NOT NULL THEN 'PROFILE'
                                              WHEN v_c.customer_id IS NOT NULL THEN 'CUSTOMER' ELSE 'LINE_CONTACT' END,
                          COALESCE(v_c.profile_id, v_c.customer_id, v_c.id),
                          jsonb_build_object('contact_id', v_c.id), jsonb_build_object('status', 'UNLINKED'),
                          v_reason, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('contact_id', p_contact_id, 'status', 'UNLINKED');
END;
$$;

CREATE OR REPLACE FUNCTION public._line_register_link(p_contact_id uuid, p_name text, p_phone text, p_actor uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c        public.line_contacts%ROWTYPE;
    v_name     text := left(btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g')), 200);
    v_phone    text := regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g');
    v_ids      uuid[];
    v_cust     uuid;
    v_known    text;
    v_creator  uuid;
    v_created  boolean := false;
    v_try      integer := 0;
BEGIN
    IF public._line_scope_blocked(p_contact_id, 'REGISTER') THEN RAISE EXCEPTION 'LINE_CONTACT_SUSPENDED' USING ERRCODE = '42501'; END IF;
    SELECT * INTO v_c FROM public.line_contacts WHERE id = p_contact_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'LINE_CONTACT_UNKNOWN' USING ERRCODE = 'P0002';
    END IF;
    IF v_c.status = 'LINKED' THEN
        RETURN jsonb_build_object('result', 'ALREADY_LINKED');
    END IF;
    IF v_name = '' OR v_phone !~ '^0[0-9]{9}$' THEN
        RETURN jsonb_build_object('result', 'INVALID');
    END IF;
    UPDATE public.line_contacts SET typed_name = v_name, typed_phone = v_phone, updated_at = now() WHERE id = v_c.id;

    SELECT array_agg(c.id ORDER BY c.created_at) INTO v_ids
      FROM public.customers c
     WHERE c.active AND regexp_replace(c.phone, '\D', '', 'g') = v_phone;

    -- Known duplicate customer data: never guess which one.
    IF COALESCE(cardinality(v_ids), 0) > 1 THEN
        UPDATE public.line_contacts SET register_status = 'DUPLICATE', register_customer_id = NULL, updated_at = now()
         WHERE id = v_c.id;
        PERFORM public._audit_line(p_actor, 'LINE_REGISTER', 'LINE_CONTACT', v_c.id,
                                   jsonb_build_object('result', 'DUPLICATE', 'matches', cardinality(v_ids)), 'FAILED');
        RETURN jsonb_build_object('result', 'DUPLICATE');
    END IF;

    IF COALESCE(cardinality(v_ids), 0) = 1 THEN
        v_cust := v_ids[1];
        -- 1 customer = 1 LINE: an existing link is never replaced automatically.
        IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.customer_id = v_cust AND x.status = 'LINKED') THEN
            UPDATE public.line_contacts SET register_status = 'PHONE_TAKEN', register_customer_id = v_cust, updated_at = now()
             WHERE id = v_c.id;
            PERFORM public._audit_line(p_actor, 'LINE_REGISTER', 'LINE_CONTACT', v_c.id,
                                       jsonb_build_object('result', 'PHONE_TAKEN', 'customer_id', v_cust), 'FAILED');
            RETURN jsonb_build_object('result', 'PHONE_TAKEN', 'customer_id', v_cust);
        END IF;
        SELECT c.name INTO v_known FROM public.customers c WHERE c.id = v_cust;
    ELSE
        -- New customer: the shop member who typed it is the creator.
        v_creator := COALESCE(p_actor, (SELECT p.id FROM public.profiles p
                                         WHERE p.role = 'OWNER' AND p.status = 'ACTIVE' ORDER BY p.created_at LIMIT 1));
        IF v_creator IS NULL THEN
            RAISE EXCEPTION 'LINE_REGISTER_NO_OWNER' USING ERRCODE = 'P0002';
        END IF;
        LOOP
            v_try := v_try + 1;
            BEGIN
                INSERT INTO public.customers (customer_code, name, phone, address, created_by)
                VALUES ('CUST-' || lpad((floor(random() * 1000000))::int::text, 6, '0'), v_name, v_phone, '-', v_creator)
                RETURNING id INTO v_cust;
                EXIT;
            EXCEPTION WHEN unique_violation THEN
                IF v_try >= 5 THEN
                    RAISE EXCEPTION 'LINE_CODE_BUSY: try again' USING ERRCODE = '40001';
                END IF;
            END;
        END LOOP;
        v_created := true;
        v_known := v_name;
        PERFORM public._audit_line(v_creator, 'CUSTOMER_CREATE', 'CUSTOMER', v_cust,
                                   jsonb_build_object('name', v_name, 'via', CASE WHEN p_actor IS NULL THEN 'LINE_SELF' ELSE 'LINE_SHOP' END));
    END IF;

    BEGIN
        UPDATE public.line_contacts
           SET status = 'LINKED', customer_id = v_cust, profile_id = NULL,
               code_failures = 0, code_locked_until = NULL, linked_at = now(), needs_review = false,
               register_status = NULL, register_customer_id = NULL, register_note = NULL,
               self_registered = (v_created AND p_actor IS NULL), updated_at = now()
         WHERE id = v_c.id;
    EXCEPTION WHEN unique_violation THEN
        -- another LINE took this customer a moment ago
        UPDATE public.line_contacts SET register_status = 'PHONE_TAKEN', register_customer_id = v_cust, updated_at = now()
         WHERE id = v_c.id;
        RETURN jsonb_build_object('result', 'PHONE_TAKEN', 'customer_id', v_cust);
    END;
    PERFORM public._audit_line(p_actor, 'LINE_LINK', 'CUSTOMER', v_cust,
                               jsonb_build_object('contact_id', v_c.id, 'via', CASE WHEN p_actor IS NULL THEN 'LINE_SELF' ELSE 'LINE_SHOP' END,
                                                  'created', v_created));
    RETURN jsonb_build_object('result', 'LINKED_CUSTOMER', 'name', v_known, 'customer_id', v_cust, 'created', v_created);
END;
$$;

CREATE OR REPLACE FUNCTION public.line_contact_register_approve(
    p_contact_id  uuid,
    p_customer_id uuid DEFAULT NULL,
    p_name        text DEFAULT NULL,
    p_phone       text DEFAULT NULL,
    p_address     jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c       public.line_contacts%ROWTYPE;
    v_cust    uuid;
    v_name    text;
    v_phone   text;
    v_addr    jsonb;
    v_text    text;
    v_details jsonb;
    v_created boolean := false;
    v_try     integer := 0;
BEGIN
    PERFORM public._require_owner();
    IF public._line_scope_blocked(p_contact_id, 'REGISTER') THEN RAISE EXCEPTION 'LINE_CONTACT_SUSPENDED' USING ERRCODE = '42501'; END IF;
    SELECT * INTO v_c FROM public.line_contacts WHERE id = p_contact_id FOR UPDATE;
    IF NOT FOUND OR v_c.status <> 'UNLINKED' OR v_c.register_status NOT IN ('PENDING', 'NEED_INFO', 'PHONE_TAKEN', 'DUPLICATE') THEN
        RAISE EXCEPTION 'LINE_CONTACT_NOT_PENDING' USING ERRCODE = '22023';
    END IF;

    IF p_customer_id IS NOT NULL THEN
        SELECT c.id, c.name INTO v_cust, v_name FROM public.customers c WHERE c.id = p_customer_id AND c.active;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'CUSTOMER_INACTIVE' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.customer_id = v_cust AND x.status = 'LINKED') THEN
            RAISE EXCEPTION 'LINE_CUSTOMER_ALREADY_LINKED' USING ERRCODE = '22023';
        END IF;
    ELSE
        v_name := left(btrim(regexp_replace(COALESCE(NULLIF(btrim(p_name), ''), v_c.typed_name, ''), '\s+', ' ', 'g')), 200);
        v_phone := regexp_replace(COALESCE(NULLIF(btrim(p_phone), ''), v_c.typed_phone, ''), '\D', '', 'g');
        IF v_name = '' OR v_phone !~ '^0[0-9]{9}$' THEN
            RAISE EXCEPTION 'LINE_REGISTER_INVALID' USING ERRCODE = '22023';
        END IF;
        -- a phone the shop already has: link THAT customer instead of making a second one
        IF EXISTS (SELECT 1 FROM public.customers c WHERE c.active AND regexp_replace(c.phone, '\D', '', 'g') = v_phone) THEN
            RAISE EXCEPTION 'LINE_CUSTOMER_PHONE_EXISTS' USING ERRCODE = '22023';
        END IF;
        v_addr := COALESCE(p_address, v_c.register_payload -> 'address', '{}'::jsonb);
        IF jsonb_typeof(v_addr) <> 'object' THEN
            v_addr := '{}'::jsonb;
        END IF;
        v_details := jsonb_strip_nulls(jsonb_build_object(
            'subDistrict', NULLIF(left(btrim(v_addr ->> 'subdistrict'), 100), ''),
            'district',    NULLIF(left(btrim(v_addr ->> 'district'), 100), ''),
            'province',    NULLIF(left(btrim(v_addr ->> 'province'), 100), ''),
            'postalCode',  NULLIF(left(btrim(v_addr ->> 'postcode'), 10), '')));
        v_text := NULLIF(btrim(concat_ws(' ',
            NULLIF(left(btrim(v_addr ->> 'address'), 300), ''),
            CASE WHEN v_details ? 'subDistrict' THEN 'ต.' || (v_details ->> 'subDistrict') END,
            CASE WHEN v_details ? 'district' THEN 'อ.' || (v_details ->> 'district') END,
            CASE WHEN v_details ? 'province' THEN 'จ.' || (v_details ->> 'province') END,
            v_details ->> 'postalCode')), '');
        LOOP
            v_try := v_try + 1;
            BEGIN
                INSERT INTO public.customers (customer_code, name, phone, address, contact_details, created_by)
                VALUES ('CUST-' || lpad((floor(random() * 1000000))::int::text, 6, '0'), v_name, v_phone,
                        COALESCE(v_text, '-'), v_details, auth.uid())
                RETURNING id INTO v_cust;
                EXIT;
            EXCEPTION WHEN unique_violation THEN
                IF v_try >= 5 THEN
                    RAISE EXCEPTION 'LINE_CODE_BUSY: try again' USING ERRCODE = '40001';
                END IF;
            END;
        END LOOP;
        v_created := true;
        PERFORM public._audit_line(auth.uid(), 'CUSTOMER_CREATE', 'CUSTOMER', v_cust,
                                   jsonb_build_object('name', v_name, 'via', 'LINE_APPROVE'));
    END IF;

    BEGIN
        UPDATE public.line_contacts
           SET status = 'LINKED', customer_id = v_cust, profile_id = NULL,
               code_failures = 0, code_locked_until = NULL, linked_at = now(), needs_review = false,
               register_status = NULL, register_customer_id = NULL, register_note = NULL,
               self_registered = false, updated_at = now()
         WHERE id = v_c.id;
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'LINE_CUSTOMER_ALREADY_LINKED' USING ERRCODE = '22023';
    END;
    PERFORM public._audit_line(auth.uid(), 'LINE_REGISTER_APPROVE', 'LINE_CONTACT', v_c.id,
                               jsonb_build_object('customer_id', v_cust, 'created', v_created, 'channel', v_c.register_payload ->> 'channel'));
    RETURN jsonb_build_object('result', 'LINKED_CUSTOMER', 'contact_id', v_c.id, 'customer_id', v_cust, 'created', v_created,
                              'name', v_name, 'notify',
                              v_c.followed AND COALESCE((public._policy('line', '{}'::jsonb) -> 'register' ->> 'notifyApproved')::boolean, true));
END;
$$;

CREATE OR REPLACE FUNCTION public.line_link_code_consume(p_line_user_id text, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c     public.line_contacts%ROWTYPE;
    v_k     public.line_link_codes%ROWTYPE;
    v_max   integer := public._line_option_int('linkMaxFailures', 5, 3, 10);
    v_lock  integer := public._line_option_int('linkLockMinutes', 15, 5, 1440);
    v_glob  integer := public._line_option_int('linkGlobalMaxFailures', 30, 10, 200);
    v_name  text;
    v_found boolean;
    v_guard jsonb;
BEGIN
    PERFORM public._line_require_server();
    v_guard := public.line_interaction_check(p_line_user_id, 'REGISTER', 'link:' || md5(COALESCE(p_code, '')));
    IF NOT (v_guard ->> 'allowed')::boolean THEN RETURN jsonb_build_object('result', v_guard ->> 'result'); END IF;
    SELECT * INTO v_c FROM public.line_contacts WHERE line_user_id = p_line_user_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'LINE_CONTACT_UNKNOWN' USING ERRCODE = 'P0002';
    END IF;
    IF v_c.code_locked_until IS NOT NULL AND v_c.code_locked_until > now() THEN
        RETURN jsonb_build_object('result', 'LOCKED', 'until', v_c.code_locked_until);
    END IF;
    IF v_c.status = 'LINKED' THEN
        RETURN jsonb_build_object('result', 'ALREADY_LINKED');
    END IF;
    IF p_code IS NULL OR p_code !~ '^([0-9]{6}|LINK-[A-HJ-NP-Z2-9]{10})$' THEN
        RETURN jsonb_build_object('result', 'INVALID');
    END IF;
    IF (SELECT count(*) FROM public.audit_logs a
         WHERE a.created_at > now() - make_interval(mins => v_lock)
           AND a.action = 'LINE_LINK_ATTEMPT' AND a.result = 'FAILED') >= v_glob THEN
        RETURN jsonb_build_object('result', 'LOCKED');
    END IF;
    SELECT * INTO v_k FROM public.line_link_codes
     WHERE code_hash = public._line_code_hash(p_code) AND used_at IS NULL AND revoked_at IS NULL
     FOR UPDATE;
    v_found := FOUND AND CASE WHEN p_code LIKE 'LINK-%'
                              THEN v_k.purpose = 'CUSTOMER' OR (v_k.purpose = 'STAFF' AND v_k.via = 'INVITE')
                              ELSE v_k.purpose = 'STAFF' AND v_k.via = 'CODE' END;
    IF NOT v_found OR v_k.expires_at <= now() THEN
        UPDATE public.line_contacts
           SET code_failures = code_failures + 1,
               code_locked_until = CASE WHEN code_failures + 1 >= v_max THEN now() + make_interval(mins => v_lock) END,
               updated_at = now()
         WHERE id = v_c.id;
        PERFORM public._audit_line(NULL, 'LINE_LINK_ATTEMPT', 'LINE_CONTACT', v_c.id,
                                   jsonb_build_object('reason', CASE WHEN v_found THEN 'EXPIRED' ELSE 'NO_MATCH' END), 'FAILED');
        RETURN jsonb_build_object('result', CASE WHEN v_c.code_failures + 1 >= v_max THEN 'LOCKED'
                                                 WHEN v_found THEN 'EXPIRED' ELSE 'INVALID' END);
    END IF;

    IF v_k.purpose = 'STAFF' THEN
        IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_k.profile_id AND p.status = 'ACTIVE') THEN
            RETURN jsonb_build_object('result', 'INVALID');
        END IF;
        IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.profile_id = v_k.profile_id AND x.status = 'LINKED') THEN
            RETURN jsonb_build_object('result', 'TARGET_TAKEN');
        END IF;
        UPDATE public.line_link_codes SET used_at = now() WHERE id = v_k.id;
        UPDATE public.line_contacts
           SET status = 'LINKED', profile_id = v_k.profile_id, customer_id = NULL,
               code_failures = 0, code_locked_until = NULL, linked_at = now(), updated_at = now()
         WHERE id = v_c.id;
        SELECT COALESCE(NULLIF(p.display_name, ''), p.username) INTO v_name FROM public.profiles p WHERE p.id = v_k.profile_id;
        PERFORM public._audit_line(v_k.profile_id, 'LINE_LINK', 'PROFILE', v_k.profile_id,
                                   jsonb_build_object('contact_id', v_c.id, 'via', v_k.via));
        PERFORM public._notify('LINE_LINKED:' || v_c.id || ':' || extract(epoch FROM now())::bigint,
                               'LINE_LINKED', 'WARNING', v_k.profile_id, NULL, 'PROFILE', v_k.profile_id,
                               'ผูก LINE กับบัญชีของคุณแล้ว',
                               'LINE ' || COALESCE(NULLIF(v_c.display_name, ''), 'ที่ไม่ทราบชื่อ')
                               || ' ถูกผูกกับบัญชีนี้ ถ้าไม่ได้ทำเอง ให้ยกเลิกการผูกทันทีและแจ้งเจ้าของร้าน');
        IF v_k.via = 'INVITE' AND v_k.created_by IS DISTINCT FROM v_k.profile_id THEN
            PERFORM public._notify('LINE_LINKED:' || v_c.id || ':issuer', 'LINE_LINKED', 'INFO', v_k.created_by, NULL,
                                   'PROFILE', v_k.profile_id, 'พนักงานผูก LINE แล้ว',
                                   COALESCE(v_name, '-') || ' ผูกกับ LINE ' || COALESCE(NULLIF(v_c.display_name, ''), 'ที่ไม่ทราบชื่อ'));
        END IF;
        RETURN jsonb_build_object('result', 'LINKED_STAFF', 'name', v_name);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = v_k.customer_id AND c.active) THEN
        RETURN jsonb_build_object('result', 'INVALID');
    END IF;
    IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.customer_id = v_k.customer_id AND x.status = 'LINKED') THEN
        RETURN jsonb_build_object('result', 'TARGET_TAKEN');
    END IF;
    UPDATE public.line_link_codes SET used_at = now() WHERE id = v_k.id;
    -- The customer's link waits for the shop to check it (owner 2026-11-11)
    UPDATE public.line_contacts
       SET status = 'LINKED', customer_id = v_k.customer_id, profile_id = NULL,
           code_failures = 0, code_locked_until = NULL, linked_at = now(), needs_review = true, updated_at = now()
     WHERE id = v_c.id;
    SELECT c.name INTO v_name FROM public.customers c WHERE c.id = v_k.customer_id;
    PERFORM public._audit_line(v_k.created_by, 'LINE_LINK', 'CUSTOMER', v_k.customer_id,
                               jsonb_build_object('contact_id', v_c.id, 'code_created_by', v_k.created_by, 'via', v_k.via));
    PERFORM public._notify('LINE_LINKED:' || v_c.id || ':' || extract(epoch FROM now())::bigint,
                           'LINE_LINKED', 'WARNING', v_k.created_by, NULL, 'CUSTOMER', v_k.customer_id,
                           'ลูกค้าผูก LINE แล้ว รอร้านตรวจ',
                           'ลูกค้า ' || COALESCE(v_name, '-') || ' ผูกกับ LINE '
                           || COALESCE(NULLIF(v_c.display_name, ''), 'ที่ไม่ทราบชื่อ')
                           || ' ตรวจแล้วกดยืนยัน หรือยกเลิกการผูกถ้าไม่ใช่ลูกค้าคนนี้');
    RETURN jsonb_build_object('result', 'LINKED_CUSTOMER', 'name', v_name);
END;
$$;

CREATE OR REPLACE FUNCTION public._line_delivery_allowed(c public.line_contacts, p_source text, p_template text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT COALESCE(c.followed AND NOT public._line_scope_blocked(c.id, 'MESSAGES') AND CASE
        -- the shop's answers while a registration is being checked: plain text only (the outbox enforces it)
        WHEN p_source = 'REGISTER' THEN p_template IN ('REGISTER_WELCOME', 'REGISTER_NEED_INFO', 'REGISTER_APPROVED', 'REGISTER_REJECTED')
        -- the shop writes to any friend: plain text, never a bill, a card or a link (the database builds it)
        WHEN p_source = 'SHOP_MESSAGE' THEN p_template = 'SHOP_MESSAGE'
        -- everything else names a person, an amount or a place: the account must be confirmed first
        ELSE c.status = 'LINKED' AND NOT c.needs_review AND (
            (c.customer_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.customers x WHERE x.id = c.customer_id AND x.active)) OR
            (c.profile_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.profiles x WHERE x.id = c.profile_id AND x.status = 'ACTIVE')))
    END, false);
$$;

CREATE OR REPLACE FUNCTION public.line_people_list(p_view text, p_search text DEFAULT NULL, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_limit integer := least(greatest(COALESCE(p_limit, 25), 1), 50);
    v_off   integer := greatest(COALESCE(p_offset, 0), 0);
    v_q     text := lower(btrim(COALESCE(p_search, '')));
BEGIN
    PERFORM public._require_active_member();
    IF p_view IS NULL OR p_view NOT IN ('ALL', 'UNREG', 'PENDING', 'NEEDINFO', 'CUSTOMERS', 'MEMBERS', 'STAFF', 'GENERAL', 'REJECTED', 'UNLINKED', 'BLOCKED') THEN
        RAISE EXCEPTION 'LINE_VIEW_INVALID' USING ERRCODE = '22023';
    END IF;
    RETURN (
        WITH base AS (
            SELECT c.*, cu.name AS customer_name, cu.phone AS customer_phone,
                   COALESCE(NULLIF(pr.display_name, ''), pr.username) AS profile_name
              FROM public.line_contacts c
              LEFT JOIN public.customers cu ON cu.id = c.customer_id
              LEFT JOIN public.profiles pr ON pr.id = c.profile_id
             WHERE public._line_people_in_view(CASE WHEN p_view = 'MEMBERS' THEN 'CUSTOMERS' ELSE p_view END, c)
               AND (p_view <> 'MEMBERS' OR EXISTS (
                       SELECT 1 FROM public.bills b
                        WHERE b.customer_id = c.customer_id AND b.status IN ('CONFIRMED', 'ACTIVE')))
               AND (v_q = '' OR position(v_q IN lower(concat_ws(' ', c.display_name, c.typed_name, c.typed_phone,
                                                                  cu.name, cu.phone, pr.display_name, pr.username))) > 0)
        ), page AS (
            SELECT * FROM base ORDER BY COALESCE(last_event_at, created_at) DESC, id LIMIT v_limit OFFSET v_off
        )
        SELECT jsonb_build_object(
            'total', (SELECT count(*) FROM base),
            'rows', COALESCE(jsonb_agg(jsonb_build_object(
                'id', id, 'display_name', display_name, 'picture_url', picture_url,
                'status', status, 'followed', followed, 'followed_at', followed_at, 'created_at', created_at,
                'last_event_at', last_event_at, 'register_status', register_status, 'register_note', register_note,
                'register_payload', register_payload, 'register_customer_id', register_customer_id,
                'typed_name', typed_name, 'typed_phone', typed_phone, 'needs_review', needs_review,
                'customer_id', customer_id, 'customer_name', customer_name, 'customer_phone', customer_phone,
                'profile_id', profile_id, 'profile_name', profile_name,
                'linked_at', linked_at, 'unlinked_at', unlinked_at, 'unlink_reason', unlink_reason,
                'self_registered', self_registered, 'restriction_count', (SELECT count(*) FROM public.line_contact_restrictions r WHERE r.contact_id = page.id AND r.revoked_at IS NULL AND (r.until_at IS NULL OR r.until_at > now()))) ORDER BY COALESCE(last_event_at, created_at) DESC, id), '[]'::jsonb))
          FROM page);
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Function grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
    public._work_order_next_job_stage(text, jsonb),
    public._line_job_staff(jsonb),
    public._line_job_holds(public.appointments, uuid),
    public._line_job_actor(text),
    public._line_member_name(uuid),
    public._line_job_tasks_cancel(uuid, uuid, text, text, jsonb)
FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION
    public.line_job_staff_list(),
    public.line_task_create_job(uuid, uuid, text, text, uuid, jsonb, text),
    public.line_job_tasks_withdraw(uuid, text, jsonb)
FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION
    public.line_job_staff_list(),
    public.line_task_create_job(uuid, uuid, text, text, uuid, jsonb, text),
    public.line_job_tasks_withdraw(uuid, text, jsonb)
TO authenticated;

REVOKE ALL ON FUNCTION
    public.line_job_accept_overdue(),
    public.line_job_detail(text, uuid)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
    public.line_job_accept_overdue(),
    public.line_job_detail(text, uuid)
TO service_role;
-- Every other function above keeps its grants (same signature, replaced).

COMMIT;
