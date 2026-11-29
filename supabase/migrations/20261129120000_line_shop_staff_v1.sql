-- Staff without an app account (owner 2026-11-29): "พนักงานไม่ต้องมีบัญชีในแอป ... ส่งงานให้พนักงานในแชทส่วนตัว",
-- "ทำแบบการเชื่อมข้อมูลแบบลูกค้า", "แยกรหัสให้ระบบรับรู้ว่ารหัสนี้คือใคร".
--
-- 1. public.shop_staff: the shop's staff list (name, phone), each with its own code EMP001, EMP002 …
--    (customers keep CUST-…), kept by the OWNER. Never an app login.
-- 2. A staff member links their own LINE like a customer: the OWNER makes a single-use LINK- code / invite for
--    that staff code, the staff member sends it from their LINE, and the link waits for the shop to confirm.
-- 3. Jobs (สั่งงาน of an appointment) and quick tasks (สั่งงานด่วน) go to a staff member of this list:
--    line_tasks.staff_id; appointments.work_order.staff.id is a shop_staff id. The staff member presses
--    รับงาน / the steps / เสร็จแล้ว in LINE and the app shows the state.
-- Due-date reminders to staff and the owner's chat command (#สั่งงาน) still go to app members (not changed here).
-- Cloud had no job, no quick task and no dispatched appointment (2026-11-29): the guard stops otherwise.

BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.line_tasks) OR EXISTS (SELECT 1 FROM public.appointments WHERE work_order ? 'staff') THEN
        RAISE EXCEPTION 'STOP: jobs or tasks already exist; they were sent to app members';
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 1. The staff list
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.shop_staff_code_seq;

CREATE TABLE IF NOT EXISTS public.shop_staff (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    staff_code text NOT NULL UNIQUE DEFAULT ('EMP' || lpad(nextval('public.shop_staff_code_seq')::text, 3, '0')),
    name       text NOT NULL,
    phone      text,
    active     boolean NOT NULL DEFAULT true,
    created_by uuid REFERENCES public.profiles(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shop_staff_name_check CHECK (btrim(name) <> '' AND length(name) <= 100),
    CONSTRAINT shop_staff_phone_check CHECK (phone IS NULL OR phone ~ '^[0-9]{9,10}$')
);
ALTER SEQUENCE public.shop_staff_code_seq OWNED BY public.shop_staff.staff_code;
ALTER TABLE public.shop_staff ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_staff FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.shop_staff_code_seq FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. LINE links, link codes and tasks name a staff member
-- ----------------------------------------------------------------------------
ALTER TABLE public.line_contacts ADD COLUMN IF NOT EXISTS staff_id uuid REFERENCES public.shop_staff(id);
ALTER TABLE public.line_contacts DROP CONSTRAINT IF EXISTS line_contacts_one_target_check;
ALTER TABLE public.line_contacts DROP CONSTRAINT IF EXISTS line_contacts_linked_check;
ALTER TABLE public.line_contacts ADD CONSTRAINT line_contacts_one_target_check CHECK (num_nonnulls(profile_id, customer_id, staff_id) <= 1);
ALTER TABLE public.line_contacts ADD CONSTRAINT line_contacts_linked_check CHECK (status <> 'LINKED' OR num_nonnulls(profile_id, customer_id, staff_id) = 1);
-- 1 staff member = 1 LINE
CREATE UNIQUE INDEX IF NOT EXISTS line_contacts_staff_uidx ON public.line_contacts (staff_id) WHERE status = 'LINKED' AND staff_id IS NOT NULL;
GRANT SELECT (staff_id) ON public.line_contacts TO authenticated;

ALTER TABLE public.line_link_codes ADD COLUMN IF NOT EXISTS staff_id uuid REFERENCES public.shop_staff(id);
ALTER TABLE public.line_link_codes DROP CONSTRAINT IF EXISTS line_link_codes_purpose_check;
ALTER TABLE public.line_link_codes DROP CONSTRAINT IF EXISTS line_link_codes_target_check;
ALTER TABLE public.line_link_codes ADD CONSTRAINT line_link_codes_purpose_check CHECK (purpose IN ('STAFF', 'CUSTOMER', 'TEAM'));
ALTER TABLE public.line_link_codes ADD CONSTRAINT line_link_codes_target_check CHECK (
    (purpose = 'STAFF' AND profile_id IS NOT NULL AND customer_id IS NULL AND staff_id IS NULL)
    OR (purpose = 'CUSTOMER' AND customer_id IS NOT NULL AND profile_id IS NULL AND staff_id IS NULL)
    OR (purpose = 'TEAM' AND staff_id IS NOT NULL AND profile_id IS NULL AND customer_id IS NULL));

ALTER TABLE public.line_tasks ADD COLUMN IF NOT EXISTS staff_id uuid REFERENCES public.shop_staff(id);
ALTER TABLE public.line_tasks DROP CONSTRAINT IF EXISTS line_tasks_target_check;
ALTER TABLE public.line_tasks ADD CONSTRAINT line_tasks_target_check CHECK (
    num_nonnulls(assignee_id, staff_id) = 1 AND (NOT job OR staff_id IS NOT NULL));
DROP INDEX IF EXISTS public.line_tasks_job_idx;
CREATE INDEX IF NOT EXISTS line_tasks_staff_idx ON public.line_tasks (staff_id, status) WHERE staff_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. The OWNER keeps the list (ลบ only while never used, else ระงับ)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._shop_staff_phone(p_phone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT NULLIF(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g'), '');
$$;

CREATE OR REPLACE FUNCTION public.shop_staff_list()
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
                   'id', s.id, 'staff_code', s.staff_code, 'name', s.name, 'phone', s.phone, 'active', s.active,
                   'contact', (SELECT jsonb_build_object('id', c.id, 'display_name', c.display_name, 'needs_review', c.needs_review,
                                                         'typed_name', c.typed_name, 'typed_phone', c.typed_phone, 'line_handle', c.line_handle)
                                 FROM public.line_contacts c WHERE c.staff_id = s.id AND c.status = 'LINKED'))
                   ORDER BY s.staff_code)
          FROM public.shop_staff s), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.shop_staff_save(p_id uuid, p_name text, p_phone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_name  text := left(btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g')), 100);
    v_phone text := public._shop_staff_phone(p_phone);
    v_row   public.shop_staff%ROWTYPE;
BEGIN
    PERFORM public._require_owner();
    IF v_name = '' THEN
        RAISE EXCEPTION 'STAFF_NAME_REQUIRED' USING ERRCODE = '22023';
    END IF;
    IF v_phone IS NOT NULL AND v_phone !~ '^[0-9]{9,10}$' THEN
        RAISE EXCEPTION 'STAFF_PHONE_INVALID' USING ERRCODE = '22023';
    END IF;
    IF p_id IS NULL THEN
        INSERT INTO public.shop_staff (name, phone, created_by) VALUES (v_name, v_phone, auth.uid()) RETURNING * INTO v_row;
        PERFORM public._audit('SHOP_STAFF_CREATE', 'SHOP_STAFF', v_row.id, NULL, to_jsonb(v_row), NULL, NULL, false, NULL, NULL, 'LINE');
    ELSE
        UPDATE public.shop_staff SET name = v_name, phone = v_phone, updated_at = now() WHERE id = p_id RETURNING * INTO v_row;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'STAFF_NOT_FOUND' USING ERRCODE = 'P0002';
        END IF;
        PERFORM public._audit('SHOP_STAFF_UPDATE', 'SHOP_STAFF', v_row.id, NULL, to_jsonb(v_row), NULL, NULL, false, NULL, NULL, 'LINE');
    END IF;
    RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.shop_staff_set_active(p_id uuid, p_active boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_row public.shop_staff%ROWTYPE;
BEGIN
    PERFORM public._require_owner();
    UPDATE public.shop_staff SET active = COALESCE(p_active, active), updated_at = now() WHERE id = p_id RETURNING * INTO v_row;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'STAFF_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    PERFORM public._audit(CASE WHEN v_row.active THEN 'SHOP_STAFF_ACTIVATE' ELSE 'SHOP_STAFF_SUSPEND' END, 'SHOP_STAFF', v_row.id,
                          NULL, jsonb_build_object('active', v_row.active), NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.shop_staff_delete(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_row  public.shop_staff%ROWTYPE;
    v_uses bigint;
BEGIN
    PERFORM public._require_owner();
    SELECT * INTO v_row FROM public.shop_staff WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'STAFF_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    -- used = a LINE link (now or before), a task, or an appointment sent to them: ระงับ instead
    v_uses := (SELECT count(*) FROM public.line_contacts c WHERE c.staff_id = p_id)
            + (SELECT count(*) FROM public.line_tasks t WHERE t.staff_id = p_id)
            + (SELECT count(*) FROM public.appointments a WHERE a.work_order -> 'staff' ->> 'id' = p_id::text);
    IF v_uses > 0 THEN
        RAISE EXCEPTION 'STAFF_IN_USE: %', v_uses USING ERRCODE = '23503';
    END IF;
    -- never used: its link codes were never sent from a LINE, so they go with it
    DELETE FROM public.line_link_codes WHERE staff_id = p_id;
    DELETE FROM public.shop_staff WHERE id = p_id;
    PERFORM public._audit('SHOP_STAFF_DELETE', 'SHOP_STAFF', p_id, to_jsonb(v_row), NULL, NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('deleted', true);
END;
$$;

-- A single-use LINK- code for one staff member, sent from their own LINE in the shop chat (like a customer's).
CREATE OR REPLACE FUNCTION public.line_link_code_create_staff(p_staff_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ttl  integer := public._line_option_int('linkCodeTtlMinutes', 10, 2, 60);
    v_exp  timestamptz := now() + make_interval(mins => v_ttl);
    v_code text;
    v_id   uuid;
    v_try  integer := 0;
BEGIN
    PERFORM public._require_owner();
    IF NOT EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.id = p_staff_id AND s.active) THEN
        RAISE EXCEPTION 'STAFF_NOT_ACTIVE' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM public.line_contacts c WHERE c.staff_id = p_staff_id AND c.status = 'LINKED') THEN
        RAISE EXCEPTION 'LINE_STAFF_ALREADY_LINKED' USING ERRCODE = '22023';
    END IF;
    UPDATE public.line_link_codes SET revoked_at = now() WHERE used_at IS NULL AND revoked_at IS NULL AND staff_id = p_staff_id;
    LOOP
        v_try := v_try + 1;
        SELECT 'LINK-' || string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (get_byte(b.r, i) % 32) + 1, 1), '' ORDER BY i)
          INTO v_code
          FROM (SELECT extensions.gen_random_bytes(10) AS r) b, generate_series(0, 9) AS i;
        BEGIN
            INSERT INTO public.line_link_codes (purpose, staff_id, code_hash, expires_at, created_by)
            VALUES ('TEAM', p_staff_id, public._line_code_hash(v_code), v_exp, auth.uid())
            RETURNING id INTO v_id;
            EXIT;
        EXCEPTION WHEN unique_violation THEN
            IF v_try >= 5 THEN
                RAISE EXCEPTION 'LINE_CODE_BUSY: try again' USING ERRCODE = '40001';
            END IF;
        END;
    END LOOP;
    PERFORM public._audit('LINE_LINK_CODE_CREATE', 'SHOP_STAFF', p_staff_id, NULL,
                          jsonb_build_object('purpose', 'TEAM', 'expires_at', v_exp), NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('code', v_code, 'expires_at', v_exp);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Who is behind a LINE (job helpers)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public._line_job_actor(text);

/** The staff member (shop_staff) behind a confirmed LINE link, still active; NULL for anyone else. */
CREATE OR REPLACE FUNCTION public._line_staff_actor(p_line_user_id text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT s.id
      FROM public.line_contacts c
      JOIN public.shop_staff s ON s.id = c.staff_id AND s.active
     WHERE c.line_user_id = p_line_user_id AND c.status = 'LINKED' AND NOT c.needs_review;
$$;

/** The active app member behind a confirmed LINE link (tasks from the owner's chat command); NULL otherwise. */
CREATE OR REPLACE FUNCTION public._line_member_actor(p_line_user_id text)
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

CREATE OR REPLACE FUNCTION public._line_staff_name(p_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT s.name FROM public.shop_staff s WHERE s.id = p_id;
$$;

-- ----------------------------------------------------------------------------
-- 5. Sending (app): jobs and quick tasks to a staff member
-- ----------------------------------------------------------------------------
/** Staff a job or a quick task can be sent to: active, LINE linked, confirmed and reachable. */
CREATE OR REPLACE FUNCTION public.line_job_staff_list()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public._require_active_member();
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'code', s.staff_code) ORDER BY s.name)
          FROM public.shop_staff s
          JOIN public.line_contacts c ON c.staff_id = s.id
         WHERE s.active AND public._line_delivery_allowed(c, 'TASK', 'TASK_NEW')), '[]'::jsonb);
END;
$$;

/** The staff member's LINE that may get a task now; raises the reason otherwise. */
CREATE OR REPLACE FUNCTION public._line_staff_contact(p_staff_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c public.line_contacts%ROWTYPE;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.id = p_staff_id AND s.active) THEN
        RAISE EXCEPTION 'STAFF_NOT_ACTIVE' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_c FROM public.line_contacts WHERE staff_id = p_staff_id AND status = 'LINKED';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'LINE_CONTACT_NOT_LINKED' USING ERRCODE = '22023';
    END IF;
    IF v_c.needs_review THEN
        RAISE EXCEPTION 'LINE_CONTACT_NEEDS_REVIEW' USING ERRCODE = '22023';
    END IF;
    IF NOT v_c.followed THEN
        RAISE EXCEPTION 'LINE_CONTACT_UNREACHABLE' USING ERRCODE = '22023';
    END IF;
    RETURN v_c.id;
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
    v_contact uuid;
    v_task    uuid;
    v_key     text;
    v_dup     uuid;
    v_a       public.appointments%ROWTYPE;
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
    v_contact := public._line_staff_contact(p_staff_id);
    -- A job has one staff member: an earlier open job task can no longer be accepted.
    UPDATE public.line_deliveries SET status = 'CANCELLED', last_error_code = 'TASK_CANCELLED', updated_at = now()
     WHERE status IN ('PENDING', 'FAILED')
       AND task_id IN (SELECT t.id FROM public.line_tasks t
                        WHERE t.appointment_id = p_appointment_id AND t.job AND t.status IN ('SENT', 'ACCEPTED'));
    UPDATE public.line_tasks
       SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = auth.uid(),
           cancel_reason = 'สั่งงานใหม่', updated_at = now()
     WHERE appointment_id = p_appointment_id AND job AND status IN ('SENT', 'ACCEPTED');

    INSERT INTO public.line_tasks (id, title, detail, staff_id, job, bill_id, appointment_id, created_by)
    VALUES (p_task_id, btrim(p_title), NULLIF(btrim(COALESCE(p_detail, '')), ''), p_staff_id, true, v_a.bill_id, p_appointment_id, auth.uid())
    RETURNING id INTO v_task;
    INSERT INTO public.line_deliveries (contact_id, source_type, source_id, task_id, template_key, messages, dedupe_key, requested_by)
    VALUES (v_contact, 'TASK', v_task, v_task, 'TASK_NEW', p_messages, v_key, auth.uid());
    PERFORM public._audit('LINE_TASK_CREATE', 'LINE_TASK', v_task, NULL,
                          jsonb_build_object('staff_id', p_staff_id, 'job', true, 'appointment_id', p_appointment_id),
                          NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('task_id', v_task, 'duplicate', false);
END;
$$;

-- Quick task (สั่งงานด่วน) to a staff member of the list (p_staff_id replaces the member id of 20261026200000).
DROP FUNCTION IF EXISTS public.line_task_create(uuid, uuid, text, text, uuid, uuid, jsonb, text);
CREATE FUNCTION public.line_task_create(
    p_task_id          uuid,
    p_staff_id         uuid,
    p_title            text,
    p_detail           text,
    p_bill_id          uuid,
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
    v_contact uuid;
    v_task    uuid;
    v_key     text;
    v_dup     uuid;
BEGIN
    PERFORM public._require_active_member();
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
    v_contact := public._line_staff_contact(p_staff_id);
    INSERT INTO public.line_tasks (id, title, detail, staff_id, bill_id, appointment_id, created_by)
    VALUES (p_task_id, btrim(p_title), NULLIF(btrim(COALESCE(p_detail, '')), ''), p_staff_id, p_bill_id, p_appointment_id, auth.uid())
    RETURNING id INTO v_task;
    INSERT INTO public.line_deliveries (contact_id, source_type, source_id, task_id, template_key, messages, dedupe_key, requested_by)
    VALUES (v_contact, 'TASK', v_task, v_task, 'TASK_NEW', p_messages, v_key, auth.uid());
    PERFORM public._audit('LINE_TASK_CREATE', 'LINE_TASK', v_task, NULL,
                          jsonb_build_object('staff_id', p_staff_id, 'bill_id', p_bill_id, 'appointment_id', p_appointment_id),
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
        SELECT t.id, t.staff_id FROM public.line_tasks t
         WHERE t.appointment_id = p_appointment_id AND t.job AND t.status IN ('SENT', 'ACCEPTED')
           AND (p_keep_staff IS NULL OR t.staff_id IS DISTINCT FROM p_keep_staff)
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
         WHERE staff_id = v_t.staff_id AND status = 'LINKED';
        IF v_contact IS NOT NULL AND v_followed AND p_messages IS NOT NULL THEN
            INSERT INTO public.line_deliveries (contact_id, source_type, source_id, task_id, template_key, messages, dedupe_key, requested_by)
            VALUES (v_contact, 'TASK', v_t.id, v_t.id, p_template, p_messages, 'W:' || v_t.id, auth.uid())
            ON CONFLICT (dedupe_key) DO NOTHING;
            v_sent := v_sent + 1;
        END IF;
        PERFORM public._audit('LINE_TASK_WITHDRAW', 'LINE_TASK', v_t.id, NULL,
                              jsonb_build_object('staff_id', v_t.staff_id, 'appointment_id', p_appointment_id),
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
        v_name := COALESCE(NULLIF(btrim(v_a.work_order -> 'staff' ->> 'name'), ''), public._line_staff_name(v_staff), '-');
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
                       'assignee', COALESCE(st.name, NULLIF(pa.display_name, ''), pa.username), 'bill_id', x.bill_id, 'bill_no', b.bill_no,
                       'created_at', x.created_at, 'accepted_at', x.accepted_at, 'done_at', x.done_at, 'issue_at', x.issue_at,
                       'cancelled_at', x.cancelled_at, 'created_by', COALESCE(NULLIF(pc.display_name, ''), pc.username),
                       'delivery', (SELECT d.status FROM public.line_deliveries d WHERE d.task_id = x.id AND d.template_key = 'TASK_NEW'
                                     ORDER BY d.created_at LIMIT 1)) ORDER BY x.created_at DESC)
              FROM (SELECT * FROM public.line_tasks t
                     WHERE NOT t.job AND (v_status IS NULL OR t.status = v_status)
                     ORDER BY t.created_at DESC
                     LIMIT least(greatest(COALESCE(p_limit, 25), 1), 100) OFFSET greatest(COALESCE(p_offset, 0), 0)) x
              LEFT JOIN public.shop_staff st ON st.id = x.staff_id
              LEFT JOIN public.profiles pa ON pa.id = x.assignee_id
              LEFT JOIN public.profiles pc ON pc.id = x.created_by
              LEFT JOIN public.bills b ON b.id = x.bill_id), '[]'::jsonb));
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. The staff member's LINE (server only)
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
    v_staff := COALESCE(public._line_staff_name(v_t.staff_id), public._line_member_name(v_t.assignee_id), '-');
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
        SELECT t.id, c.id AS contact_id, t.title, t.appointment_id, t.staff_id
          FROM public.line_tasks t
          JOIN public.line_contacts c ON c.staff_id = t.staff_id AND c.status = 'LINKED' AND c.followed
         WHERE t.status = 'SENT' AND t.staff_id IS NOT NULL
           AND t.created_at < now() - make_interval(mins => v_min) AND t.created_at > now() - interval '1 day'
           AND NOT EXISTS (SELECT 1 FROM public.line_deliveries d WHERE d.dedupe_key = 'X:ACCEPT_LATE:' || t.id)
    LOOP
        PERFORM public._notify('ACCEPT_LATE:' || v_row.id, 'JOB_ACCEPT_LATE', 'WARNING', NULL, 'appointments',
                               'APPOINTMENT', COALESCE(v_row.appointment_id, v_row.id),
                               'พนักงานยังไม่รับงาน: ' || v_row.title,
                               'พนักงาน ' || COALESCE(public._line_staff_name(v_row.staff_id), '-')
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
    v_actor := public._line_staff_actor(p_line_user_id);
    SELECT * INTO v_t FROM public.line_tasks WHERE id = p_task_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF NOT v_t.job OR v_actor IS NULL OR v_actor IS DISTINCT FROM v_t.staff_id THEN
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
    v_t      public.line_tasks%ROWTYPE;
    v_a      public.appointments%ROWTYPE;
    v_staff  uuid;
    v_member uuid;
BEGIN
    PERFORM public._line_require_server();
    IF public._line_user_blocked(p_line_user_id, 'WORK') THEN RETURN jsonb_build_object('result', 'SUSPENDED'); END IF;
    IF p_action NOT IN ('ACCEPT', 'DONE') THEN
        RETURN jsonb_build_object('result', 'INVALID_STATE');
    END IF;
    v_staff := public._line_staff_actor(p_line_user_id);
    v_member := public._line_member_actor(p_line_user_id);
    SELECT * INTO v_t FROM public.line_tasks WHERE id = p_task_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF NOT ((v_t.staff_id IS NOT NULL AND v_t.staff_id = v_staff) OR (v_t.assignee_id IS NOT NULL AND v_t.assignee_id = v_member)) THEN
        PERFORM public._audit_line(NULL, 'LINE_TASK_POSTBACK', 'LINE_TASK', p_task_id,
                                   jsonb_build_object('reason', 'NOT_ASSIGNEE'), 'FAILED');
        RETURN jsonb_build_object('result', 'NOT_ASSIGNEE');
    END IF;

    IF v_t.job THEN
        IF p_action = 'DONE' OR v_t.status = 'CANCELLED' THEN
            RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
        END IF;
        SELECT * INTO v_a FROM public.appointments WHERE id = v_t.appointment_id FOR UPDATE;
        IF NOT FOUND OR NOT public._line_job_holds(v_a, v_staff) THEN
            PERFORM public._audit_line(NULL, 'LINE_TASK_POSTBACK', 'LINE_TASK', p_task_id,
                                       jsonb_build_object('reason', 'NOT_HOLDER', 'staff_id', v_staff), 'FAILED');
            RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
        END IF;
        IF v_t.status IN ('ACCEPTED', 'DONE') THEN
            RETURN jsonb_build_object('result', 'ALREADY', 'status', v_t.status,
                                      'next_stage', public._work_order_next_job_stage(v_a.appointment_type, v_a.work_order -> 'events'));
        END IF;
        UPDATE public.line_tasks SET status = 'ACCEPTED', accepted_at = COALESCE(accepted_at, now()), updated_at = now()
         WHERE id = p_task_id;
        PERFORM public._audit_line(NULL, 'LINE_TASK_ACCEPT', 'LINE_TASK', p_task_id, jsonb_build_object('from', v_t.status, 'staff_id', v_staff));
        -- รับงาน of the current dispatch: appended once, earlier steps are never rewritten
        IF NOT ('ACCEPT' = ANY (public._work_order_run_done(v_a.work_order -> 'events'))) THEN
            UPDATE public.appointments a
               SET work_order = jsonb_set(COALESCE(a.work_order, '{}'::jsonb), '{events}',
                       (CASE WHEN jsonb_typeof(a.work_order -> 'events') = 'array' THEN a.work_order -> 'events' ELSE '[]'::jsonb END)
                       || jsonb_build_array(jsonb_build_object(
                           'id', gen_random_uuid(), 'stage', 'ACCEPT', 'status', 'DONE',
                           'by', COALESCE(public._line_staff_name(v_staff), '-') || ' (LINE)',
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
    PERFORM public._audit_line(v_member, CASE WHEN p_action = 'ACCEPT' THEN 'LINE_TASK_ACCEPT' ELSE 'LINE_TASK_DONE' END,
                               'LINE_TASK', p_task_id, jsonb_build_object('from', v_t.status, 'staff_id', v_staff));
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

    v_actor := public._line_staff_actor(p_line_user_id);
    SELECT * INTO v_t FROM public.line_tasks WHERE id = p_task_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF NOT v_t.job OR v_actor IS NULL OR v_actor IS DISTINCT FROM v_t.staff_id THEN
        PERFORM public._audit_line(NULL, 'LINE_TASK_STEP', 'LINE_TASK', p_task_id,
                                   jsonb_build_object('reason', 'NOT_ASSIGNEE', 'stage', v_stage), 'FAILED');
        RETURN jsonb_build_object('result', 'NOT_ASSIGNEE');
    END IF;
    IF v_t.status = 'CANCELLED' THEN
        RETURN jsonb_build_object('result', 'INVALID_STATE', 'status', v_t.status);
    END IF;
    SELECT * INTO v_a FROM public.appointments WHERE id = v_t.appointment_id FOR UPDATE;
    IF NOT FOUND OR NOT public._line_job_holds(v_a, v_actor) THEN
        PERFORM public._audit_line(NULL, 'LINE_TASK_STEP', 'LINE_TASK', p_task_id,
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
        'by', COALESCE(public._line_staff_name(v_actor), '-') || ' (LINE)',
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
    PERFORM public._audit_line(NULL, 'LINE_TASK_STEP', 'LINE_TASK', p_task_id,
                               jsonb_build_object('stage', v_stage, 'staff_id', v_actor, 'appointment_id', v_a.id,
                                                  'note', v_note, 'photos', cardinality(v_photos)));
    RETURN jsonb_build_object('result', 'STEP_DONE', 'stage', v_stage, 'next_stage', v_next);
END;
$function$;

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
                     WHERE t.status IN ('SENT', 'ACCEPTED', 'ISSUE')
                       AND ((v.staff_id IS NOT NULL AND t.staff_id = v.staff_id)
                         OR (v.profile_id IS NOT NULL AND t.assignee_id = v.profile_id))
                     ORDER BY t.created_at
                     LIMIT 10) t
              LEFT JOIN public.bills b ON b.id = t.bill_id), '[]'::jsonb));
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Who a LINE is: staff of the list count as staff (menu, messages, lists)
-- ----------------------------------------------------------------------------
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
            (c.profile_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.profiles x WHERE x.id = c.profile_id AND x.status = 'ACTIVE')) OR
            (c.staff_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.shop_staff x WHERE x.id = c.staff_id AND x.active)))
    END, false);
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
        WHEN c.status = 'LINKED' AND NOT c.needs_review AND c.staff_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.id = c.staff_id AND s.active) THEN 'STAFF'
        ELSE 'GENERAL'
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
        WHEN 'STAFF'     THEN c.status = 'LINKED' AND (c.profile_id IS NOT NULL OR c.staff_id IS NOT NULL)
        WHEN 'GENERAL'   THEN c.status = 'UNLINKED' AND c.followed AND c.register_status IS DISTINCT FROM 'REJECTED'
        WHEN 'REJECTED'  THEN c.status = 'UNLINKED' AND c.register_status = 'REJECTED'
        WHEN 'UNLINKED'  THEN c.status = 'UNLINKED' AND c.unlinked_at IS NOT NULL
        WHEN 'BLOCKED'   THEN NOT c.followed AND c.followed_at IS NOT NULL
        ELSE false
    END;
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
                   COALESCE(NULLIF(pr.display_name, ''), pr.username) AS profile_name,
                   st.name AS staff_name, st.staff_code
              FROM public.line_contacts c
              LEFT JOIN public.customers cu ON cu.id = c.customer_id
              LEFT JOIN public.profiles pr ON pr.id = c.profile_id
              LEFT JOIN public.shop_staff st ON st.id = c.staff_id
             WHERE public._line_people_in_view(CASE WHEN p_view = 'MEMBERS' THEN 'CUSTOMERS' ELSE p_view END, c)
               AND (p_view <> 'MEMBERS' OR EXISTS (
                       SELECT 1 FROM public.bills b
                        WHERE b.customer_id = c.customer_id AND b.status IN ('CONFIRMED', 'ACTIVE')))
               AND (v_q = '' OR position(v_q IN lower(concat_ws(' ', c.display_name, c.typed_name, c.typed_phone,
                                                                  cu.name, cu.phone, pr.display_name, pr.username,
                                                                  st.name, st.phone, st.staff_code))) > 0)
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
                'staff_id', staff_id, 'staff_name', staff_name, 'staff_code', staff_code,
                'linked_at', linked_at, 'unlinked_at', unlinked_at, 'unlink_reason', unlink_reason,
                'self_registered', self_registered, 'restriction_count', (SELECT count(*) FROM public.line_contact_restrictions r WHERE r.contact_id = page.id AND r.revoked_at IS NULL AND (r.until_at IS NULL OR r.until_at > now()))) ORDER BY COALESCE(last_event_at, created_at) DESC, id), '[]'::jsonb))
          FROM page);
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
            'target', COALESCE(cu.name, st.name || ' (' || st.staff_code || ')', NULLIF(pr.display_name, ''), pr.username),
            'created_at', k.created_at, 'expires_at', k.expires_at, 'used_at', k.used_at, 'revoked_at', k.revoked_at,
            'state', CASE WHEN k.used_at IS NOT NULL THEN 'USED' WHEN k.revoked_at IS NOT NULL THEN 'REVOKED'
                          WHEN k.expires_at <= now() THEN 'EXPIRED' ELSE 'OPEN' END,
            'created_by', COALESCE(NULLIF(cb.display_name, ''), cb.username)) ORDER BY k.created_at DESC)
          FROM (SELECT * FROM public.line_link_codes ORDER BY created_at DESC LIMIT least(greatest(COALESCE(p_limit, 50), 1), 100)) k
          LEFT JOIN public.customers cu ON cu.id = k.customer_id
          LEFT JOIN public.shop_staff st ON st.id = k.staff_id
          LEFT JOIN public.profiles pr ON pr.id = k.profile_id
          LEFT JOIN public.profiles cb ON cb.id = k.created_by), '[]'::jsonb);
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
       SET status = 'UNLINKED', profile_id = NULL, customer_id = NULL, staff_id = NULL,
           unlinked_at = now(), unlinked_by = auth.uid(), unlink_reason = v_reason, updated_at = now()
     WHERE id = p_contact_id;
    -- Nothing still queued may reach a person who is no longer linked.
    UPDATE public.line_deliveries SET status = 'CANCELLED', last_error_code = 'UNLINKED', updated_at = now()
     WHERE contact_id = p_contact_id AND status IN ('PENDING', 'FAILED');
    PERFORM public._audit('LINE_UNLINK', CASE WHEN v_c.profile_id IS NOT NULL THEN 'PROFILE'
                                              WHEN v_c.customer_id IS NOT NULL THEN 'CUSTOMER'
                                              WHEN v_c.staff_id IS NOT NULL THEN 'SHOP_STAFF' ELSE 'LINE_CONTACT' END,
                          COALESCE(v_c.profile_id, v_c.customer_id, v_c.staff_id, v_c.id),
                          jsonb_build_object('contact_id', v_c.id), jsonb_build_object('status', 'UNLINKED'),
                          v_reason, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('contact_id', p_contact_id, 'status', 'UNLINKED');
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Linking a staff member's LINE, like a customer's (the link waits for the shop)
-- ----------------------------------------------------------------------------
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
    v_staff    uuid;
    v_code     text;
    v_id       uuid;
    v_try      integer := 0;
BEGIN
    PERFORM public._require_owner();
    IF p_kind = 'STAFF' THEN
        v_profile := p_target::uuid;
        IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_profile AND p.status = 'ACTIVE') THEN
            RAISE EXCEPTION 'MEMBER_NOT_ACTIVE' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.profile_id = v_profile AND x.status = 'LINKED') THEN
            RAISE EXCEPTION 'LINE_MEMBER_ALREADY_LINKED' USING ERRCODE = '22023';
        END IF;
    ELSIF p_kind = 'TEAM' THEN
        v_staff := p_target::uuid;
        IF NOT EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.id = v_staff AND s.active) THEN
            RAISE EXCEPTION 'STAFF_NOT_ACTIVE' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.staff_id = v_staff AND x.status = 'LINKED') THEN
            RAISE EXCEPTION 'LINE_STAFF_ALREADY_LINKED' USING ERRCODE = '22023';
        END IF;
    ELSIF p_kind = 'CUSTOMER' THEN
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
            OR (v_customer IS NOT NULL AND customer_id = v_customer)
            OR (v_staff IS NOT NULL AND staff_id = v_staff));
    LOOP
        v_try := v_try + 1;
        SELECT 'LINK-' || string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (get_byte(b.r, i) % 32) + 1, 1), '' ORDER BY i)
          INTO v_code
          FROM (SELECT extensions.gen_random_bytes(10) AS r) b, generate_series(0, 9) AS i;
        BEGIN
            INSERT INTO public.line_link_codes (purpose, profile_id, customer_id, staff_id, code_hash, expires_at, created_by, via)
            VALUES (p_kind, v_profile, v_customer, v_staff, public._line_code_hash(v_code), v_exp, auth.uid(), 'INVITE')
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
                              THEN v_k.purpose IN ('CUSTOMER', 'TEAM') OR (v_k.purpose = 'STAFF' AND v_k.via = 'INVITE')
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
           SET status = 'LINKED', profile_id = v_k.profile_id, customer_id = NULL, staff_id = NULL,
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

    IF v_k.purpose = 'TEAM' THEN
        SELECT s.name INTO v_name FROM public.shop_staff s WHERE s.id = v_k.staff_id AND s.active;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('result', 'INVALID');
        END IF;
        IF EXISTS (SELECT 1 FROM public.line_contacts x WHERE x.staff_id = v_k.staff_id AND x.status = 'LINKED') THEN
            RETURN jsonb_build_object('result', 'TARGET_TAKEN');
        END IF;
        UPDATE public.line_link_codes SET used_at = now() WHERE id = v_k.id;
        -- like a customer's: the link waits for the shop to check it (owner 2026-11-29)
        UPDATE public.line_contacts
           SET status = 'LINKED', staff_id = v_k.staff_id, profile_id = NULL, customer_id = NULL,
               code_failures = 0, code_locked_until = NULL, linked_at = now(), needs_review = true, updated_at = now()
         WHERE id = v_c.id;
        PERFORM public._audit_line(v_k.created_by, 'LINE_LINK', 'SHOP_STAFF', v_k.staff_id,
                                   jsonb_build_object('contact_id', v_c.id, 'code_created_by', v_k.created_by, 'via', v_k.via));
        PERFORM public._notify('LINE_LINKED:' || v_c.id || ':' || extract(epoch FROM now())::bigint,
                               'LINE_LINKED', 'WARNING', v_k.created_by, NULL, 'LINE_CONTACT', v_c.id,
                               'พนักงานผูก LINE แล้ว รอร้านตรวจ',
                               'พนักงาน ' || COALESCE(v_name, '-') || ' ผูกกับ LINE '
                               || COALESCE(NULLIF(v_c.display_name, ''), 'ที่ไม่ทราบชื่อ')
                               || ' ตรวจแล้วกดยืนยัน หรือยกเลิกการผูกถ้าไม่ใช่พนักงานคนนี้');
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
       SET status = 'LINKED', customer_id = v_k.customer_id, profile_id = NULL, staff_id = NULL,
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
    v_wait    boolean;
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
    IF FOUND AND v_k.purpose IN ('CUSTOMER', 'TEAM') AND v_tphone = '' THEN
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
    ELSIF v_k.purpose = 'TEAM' THEN
        SELECT s.name, s.phone INTO v_known, v_phone FROM public.shop_staff s WHERE s.id = v_k.staff_id;
        v_review := v_phone IS NOT NULL AND right(v_tphone, 9) IS DISTINCT FROM right(v_phone, 9);
    ELSE
        SELECT c.name, regexp_replace(c.phone, '[^0-9]', '', 'g') INTO v_known, v_phone
          FROM public.customers c WHERE c.id = v_k.customer_id;
        v_review := right(v_tphone, 9) IS DISTINCT FROM right(COALESCE(v_phone, ''), 9);
    END IF;
    v_review := v_review OR NOT public._line_name_matches(v_name, COALESCE(v_known, ''));
    -- A customer's and a staff member's link always wait for the shop (owner 2026-11-11 / 2026-11-29)
    v_wait := v_review OR v_k.purpose IN ('CUSTOMER', 'TEAM');

    UPDATE public.line_contacts
       SET typed_name = v_name,
           typed_phone = NULLIF(v_tphone, ''),
           line_handle = NULLIF(left(btrim(COALESCE(p_line_handle, '')), 60), ''),
           needs_review = v_wait,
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
    RETURN v_res || jsonb_build_object('needs_review', v_wait, 'kind', v_k.purpose);
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Function grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION
    public._shop_staff_phone(text),
    public._line_staff_actor(text),
    public._line_member_actor(text),
    public._line_staff_name(uuid),
    public._line_staff_contact(uuid)
FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION
    public.shop_staff_list(),
    public.shop_staff_save(uuid, text, text),
    public.shop_staff_set_active(uuid, boolean),
    public.shop_staff_delete(uuid),
    public.line_link_code_create_staff(uuid),
    public.line_task_create(uuid, uuid, text, text, uuid, uuid, jsonb, text)
FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION
    public.shop_staff_list(),
    public.shop_staff_save(uuid, text, text),
    public.shop_staff_set_active(uuid, boolean),
    public.shop_staff_delete(uuid),
    public.line_link_code_create_staff(uuid),
    public.line_task_create(uuid, uuid, text, text, uuid, uuid, jsonb, text)
TO authenticated;
-- Every other function above keeps its grants (same signature, replaced).

COMMIT;
