-- LINE notices per staff member (owner 2026-12-02).
--   Settings › LINE › การแจ้งเตือน: two pages, พนักงานในระบบ (app members with their own LINE) and พนักงานนอกระบบ
--   (the staff list EMP001…, LINE only). Pick one person from a dropdown and switch each notice on or off for that
--   person; the due-date notices also have that person's own lead time / repeat. A person nobody has set up gets no
--   notice (only the jobs sent to them, as before). Nothing goes to "every staff member" any more.
--   Notices a person can get:
--     due dates  RENTAL_DUE_SOON, RENTAL_DUE_TODAY, RENTAL_OVERDUE, PAYMENT_DUE, APPOINTMENT_DUE
--                (staff of the list: an appointment only when the job is theirs)
--     events     DELIVERY_DUE, LOW_STOCK, JOB_STEP, JOB_ACCEPT_LATE, LINE_PAY_TAP, LINE_SLIP, LINE_RETURN_REQUEST,
--                LINE_REGISTER_PENDING, LINE_FRIEND_NEW
--   The shop-wide staff switches policies.line.notify and policies.line.staffReminders are removed (replaced).
--   policies.line.staffAlerts (the พนักงาน switch at the top of the LINE menu) now stops every automatic staff notice.
--   The owner: unchanged switch (ownerAlerts); the in-app notices that reach the owner's LINE are a fixed list now
--   (the 8 of the old staff list + registration waiting + customer tapped pay), no longer the old staff switches.
-- Run in SQL Editor as one step, after 20261202100000. Cloud had no linked staff (2026-12-02), so nobody loses a notice.
BEGIN;

-- ----------------------------------------------------------------------------
-- 1. One row per person: their own switches { KEY: { enabled, leadMinutes?, repeatDays? } }
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.line_alert_prefs (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id uuid UNIQUE REFERENCES public.profiles(id),
    staff_id   uuid UNIQUE REFERENCES public.shop_staff(id),
    alerts     jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT line_alert_prefs_one_person_check CHECK (num_nonnulls(profile_id, staff_id) = 1),
    CONSTRAINT line_alert_prefs_alerts_check CHECK (jsonb_typeof(alerts) = 'object')
);
ALTER TABLE public.line_alert_prefs ENABLE ROW LEVEL SECURITY;
-- read and written only through the functions below
REVOKE ALL ON TABLE public.line_alert_prefs FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._line_alert_due_keys()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT ARRAY['RENTAL_DUE_SOON', 'RENTAL_DUE_TODAY', 'RENTAL_OVERDUE', 'PAYMENT_DUE', 'APPOINTMENT_DUE'];
$$;

-- in-app notices (notifications.event_type) a staff member may also get on LINE
CREATE OR REPLACE FUNCTION public._line_staff_alert_types()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT ARRAY['DELIVERY_DUE', 'LOW_STOCK', 'JOB_STEP', 'JOB_ACCEPT_LATE', 'LINE_PAY_TAP', 'LINE_SLIP',
                 'LINE_RETURN_REQUEST', 'LINE_REGISTER_PENDING', 'LINE_FRIEND_NEW'];
$$;

-- in-app notices that reach the owner's LINE (slip and return request have their own LINE message to the owner)
CREATE OR REPLACE FUNCTION public._line_owner_alert_types()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT ARRAY['APPOINTMENT_DUE', 'DELIVERY_DUE', 'RENTAL_DUE_SOON', 'RENTAL_OVERDUE', 'PAYMENT_DUE', 'LOW_STOCK',
                 'JOB_STEP', 'JOB_ACCEPT_LATE', 'LINE_REGISTER_PENDING', 'LINE_PAY_TAP'];
$$;

CREATE OR REPLACE FUNCTION public._line_alert_prefs_check(p_alerts jsonb)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
    v_key text;
    v_val jsonb;
    v_f   text;
    v_fv  jsonb;
    v_num numeric;
BEGIN
    IF p_alerts IS NULL OR jsonb_typeof(p_alerts) <> 'object' THEN
        RAISE EXCEPTION 'INVALID_ALERTS' USING ERRCODE = '22023';
    END IF;
    FOR v_key, v_val IN SELECT * FROM jsonb_each(p_alerts) LOOP
        IF NOT (v_key = ANY (public._line_alert_due_keys() || public._line_staff_alert_types())) OR jsonb_typeof(v_val) <> 'object' THEN
            RAISE EXCEPTION 'INVALID_ALERTS: %', left(v_key, 60) USING ERRCODE = '22023';
        END IF;
        FOR v_f, v_fv IN SELECT * FROM jsonb_each(v_val) LOOP
            IF v_f = 'enabled' THEN
                IF jsonb_typeof(v_fv) <> 'boolean' THEN
                    RAISE EXCEPTION 'INVALID_ALERTS: %.%', v_key, v_f USING ERRCODE = '22023';
                END IF;
            ELSIF (v_f = 'leadMinutes' AND v_key IN ('RENTAL_DUE_SOON', 'PAYMENT_DUE', 'APPOINTMENT_DUE'))
               OR (v_f = 'repeatDays' AND v_key IN ('RENTAL_OVERDUE', 'PAYMENT_DUE')) THEN
                IF jsonb_typeof(v_fv) <> 'number' THEN
                    RAISE EXCEPTION 'INVALID_ALERTS: %.%', v_key, v_f USING ERRCODE = '22023';
                END IF;
                v_num := (v_fv #>> '{}')::numeric;
                IF v_num <> trunc(v_num) OR (v_f = 'leadMinutes' AND v_num NOT BETWEEN 5 AND 4320)
                   OR (v_f = 'repeatDays' AND v_num NOT BETWEEN 0 AND 30) THEN
                    RAISE EXCEPTION 'INVALID_ALERTS: %.%', v_key, v_f USING ERRCODE = '22023';
                END IF;
            ELSE
                RAISE EXCEPTION 'INVALID_ALERTS: %.%', v_key, left(v_f, 40) USING ERRCODE = '22023';
            END IF;
        END LOOP;
    END LOOP;
END;
$$;

-- A staff member never used can still be deleted (as 20261129120000): their switches go with them (settings, no history)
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
    DELETE FROM public.line_alert_prefs WHERE staff_id = p_id;
    DELETE FROM public.shop_staff WHERE id = p_id;
    PERFORM public._audit('SHOP_STAFF_DELETE', 'SHOP_STAFF', p_id, to_jsonb(v_row), NULL, NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN jsonb_build_object('deleted', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. The two pages (OWNER): the linked people of a group with their switches, and the save of one person
--    MEMBERS = app members (not OWNER) with a confirmed LINE; STAFF = the staff list with a confirmed LINE
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_alert_people(p_group text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public._require_owner();
    IF p_group = 'MEMBERS' THEN
        RETURN COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', p.id, 'code', p.role::text, 'name', COALESCE(NULLIF(btrim(p.display_name), ''), p.username),
                       'line_name', c.display_name, 'alerts', COALESCE(a.alerts, '{}'::jsonb))
                       ORDER BY lower(COALESCE(NULLIF(btrim(p.display_name), ''), p.username)))
              FROM public.line_contacts c
              JOIN public.profiles p ON p.id = c.profile_id
              LEFT JOIN public.line_alert_prefs a ON a.profile_id = p.id
             WHERE c.status = 'LINKED' AND NOT c.needs_review AND p.status = 'ACTIVE' AND p.role <> 'OWNER'), '[]'::jsonb);
    ELSIF p_group = 'STAFF' THEN
        RETURN COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', s.id, 'code', s.staff_code, 'name', s.name,
                       'line_name', c.display_name, 'alerts', COALESCE(a.alerts, '{}'::jsonb))
                       ORDER BY s.staff_code)
              FROM public.line_contacts c
              JOIN public.shop_staff s ON s.id = c.staff_id
              LEFT JOIN public.line_alert_prefs a ON a.staff_id = s.id
             WHERE c.status = 'LINKED' AND NOT c.needs_review AND s.active), '[]'::jsonb);
    END IF;
    RAISE EXCEPTION 'INVALID_GROUP' USING ERRCODE = '22023';
END;
$$;

CREATE OR REPLACE FUNCTION public.line_alert_prefs_save(p_group text, p_id uuid, p_alerts jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_row public.line_alert_prefs%ROWTYPE;
BEGIN
    PERFORM public._require_owner();
    PERFORM public._line_alert_prefs_check(p_alerts);
    IF p_group = 'MEMBERS' THEN
        IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_id AND p.status = 'ACTIVE' AND p.role <> 'OWNER') THEN
            RAISE EXCEPTION 'PERSON_NOT_FOUND' USING ERRCODE = 'P0002';
        END IF;
        INSERT INTO public.line_alert_prefs (profile_id, alerts, updated_by) VALUES (p_id, p_alerts, auth.uid())
        ON CONFLICT (profile_id) DO UPDATE SET alerts = EXCLUDED.alerts, updated_by = EXCLUDED.updated_by, updated_at = now()
        RETURNING * INTO v_row;
    ELSIF p_group = 'STAFF' THEN
        IF NOT EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.id = p_id AND s.active) THEN
            RAISE EXCEPTION 'PERSON_NOT_FOUND' USING ERRCODE = 'P0002';
        END IF;
        INSERT INTO public.line_alert_prefs (staff_id, alerts, updated_by) VALUES (p_id, p_alerts, auth.uid())
        ON CONFLICT (staff_id) DO UPDATE SET alerts = EXCLUDED.alerts, updated_by = EXCLUDED.updated_by, updated_at = now()
        RETURNING * INTO v_row;
    ELSE
        RAISE EXCEPTION 'INVALID_GROUP' USING ERRCODE = '22023';
    END IF;
    PERFORM public._audit('LINE_ALERT_PREFS_SAVE', CASE WHEN p_group = 'MEMBERS' THEN 'PROFILE' ELSE 'SHOP_STAFF' END, p_id,
                          NULL, jsonb_build_object('alerts', v_row.alerts), NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN v_row.alerts;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. In-app notices to LINE: every notice someone may get is handed over (was: the old staff switches only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_notifications_claim(p_limit integer DEFAULT 100)
RETURNS TABLE (notification_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
    PERFORM public._line_require_server();
    RETURN QUERY
    WITH picked AS (
        SELECT n.id FROM public.notifications n
         WHERE n.line_fanout_at IS NULL AND n.created_at > now() - interval '1 day'
         ORDER BY n.created_at
         LIMIT least(greatest(COALESCE(p_limit, 100), 1), 500)
         FOR UPDATE SKIP LOCKED
    ), marked AS (
        UPDATE public.notifications n SET line_fanout_at = now()
          FROM picked WHERE n.id = picked.id
        RETURNING n.id, n.event_type
    )
    SELECT m.id FROM marked m
     WHERE m.event_type = ANY (public._line_owner_alert_types() || public._line_staff_alert_types());
END;
$$;

-- Who gets one notice on LINE, with the outbox key: the owner (ownerAlerts, the notices meant for them) and each staff
-- member whose own switch is on (staffAlerts). The app makes one notice per member for some events; a staff member
-- still gets one LINE per event (the key leaves out the member the notice was made for).
DROP FUNCTION IF EXISTS public.line_notification_recipients(uuid);
CREATE FUNCTION public.line_notification_recipients(p_notification_id uuid)
RETURNS TABLE (contact_id uuid, profile_id uuid, dedupe_key text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
    v_n        public.notifications%ROWTYPE;
    v_owner_on boolean := COALESCE((public._policy('line', '{}'::jsonb) -> 'ownerAlerts' ->> 'enabled')::boolean, true);
    v_staff_on boolean := COALESCE((public._policy('line', '{}'::jsonb) -> 'staffAlerts' ->> 'enabled')::boolean, true);
    v_event    text;
BEGIN
    PERFORM public._line_require_server();
    SELECT * INTO v_n FROM public.notifications WHERE id = p_notification_id;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    IF v_owner_on AND v_n.event_type = ANY (public._line_owner_alert_types()) THEN
        RETURN QUERY
        SELECT c.id, c.profile_id, 'N:' || v_n.id || ':' || c.id
          FROM public.line_contacts c
          JOIN public.profiles p ON p.id = c.profile_id AND p.status = 'ACTIVE' AND p.role = 'OWNER'
         WHERE c.status = 'LINKED' AND c.followed
           AND (c.profile_id = v_n.recipient_user_id
                OR (v_n.recipient_menu IS NOT NULL AND public._member_has_menu(c.profile_id, v_n.recipient_menu)));
    END IF;
    IF v_staff_on AND v_n.event_type = ANY (public._line_staff_alert_types()) THEN
        v_event := v_n.event_type || ':' || CASE WHEN v_n.recipient_user_id IS NULL THEN v_n.event_key
                                                 ELSE regexp_replace(v_n.event_key, ':' || v_n.recipient_user_id::text || '$', '') END;
        RETURN QUERY
        SELECT c.id, c.profile_id, 'NS:' || md5(v_event) || ':' || c.id
          FROM public.line_alert_prefs a
          JOIN public.line_contacts c ON c.status = 'LINKED'
                                     AND ((a.profile_id IS NOT NULL AND c.profile_id = a.profile_id)
                                       OR (a.staff_id IS NOT NULL AND c.staff_id = a.staff_id))
         WHERE COALESCE((a.alerts -> v_n.event_type ->> 'enabled')::boolean, false)
           AND (a.profile_id IS NULL OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = a.profile_id AND p.role <> 'OWNER'))
           AND public._line_delivery_allowed(c, 'NOTIFICATION', 'STAFF_NOTICE');
    END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Due dates: each staff member by their own switches and lead times (staff of the list: an appointment only when
--    the job is theirs); the owner as before (every rule, standard lead time) while ownerAlerts is on
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._line_team_reminder_rows(p_auto boolean)
RETURNS TABLE (audience text, rule text, source_type text, source_id uuid, contact_id uuid, customer_name text,
               ref_no text, due_at timestamptz, amount numeric, days_left integer, dedupe_key text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
    v_line  jsonb := public._policy('line', '{}'::jsonb);
    v_owner jsonb := '{"RENTAL_DUE_SOON": {"enabled": true}, "RENTAL_DUE_TODAY": {"enabled": true}, "RENTAL_OVERDUE": {"enabled": true},
                       "PAYMENT_DUE": {"enabled": true}, "APPOINTMENT_DUE": {"enabled": true}}'::jsonb;
BEGIN
    IF p_auto AND COALESCE((v_line -> 'staffAlerts' ->> 'enabled')::boolean, true) THEN
        RETURN QUERY
        SELECT 'STAFF', i.rule, i.source_type, i.source_id, c.id, i.customer_name, i.ref_no, i.due_at, i.amount, i.days_left,
               'T:' || i.item_key || ':' || c.id
          FROM public.line_alert_prefs a
          JOIN public.line_contacts c ON c.status = 'LINKED' AND NOT c.needs_review AND c.followed
                                     AND ((a.profile_id IS NOT NULL AND c.profile_id = a.profile_id)
                                       OR (a.staff_id IS NOT NULL AND c.staff_id = a.staff_id))
          CROSS JOIN LATERAL public._line_reminder_items(a.alerts, true) i
         WHERE (a.profile_id IS NULL OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = a.profile_id AND p.role <> 'OWNER'))
           AND (a.staff_id IS NULL OR i.rule <> 'APPOINTMENT_DUE'
                OR EXISTS (SELECT 1 FROM public.appointments ap WHERE ap.id = i.source_id AND public._line_job_staff(ap.work_order) = a.staff_id))
           AND public._line_delivery_allowed(c, i.source_type, 'STAFF_NOTICE');
    END IF;
    IF COALESCE((v_line -> 'ownerAlerts' ->> 'enabled')::boolean, true) THEN
        RETURN QUERY
        SELECT 'OWNER', i.rule, i.source_type, i.source_id, c.id, i.customer_name, i.ref_no, i.due_at, i.amount, i.days_left,
               'O:' || i.item_key || ':' || c.id
          FROM public._line_reminder_items(v_owner, p_auto) i
          CROSS JOIN public.line_contacts c
          JOIN public.profiles p ON p.id = c.profile_id
         WHERE c.status = 'LINKED' AND NOT c.needs_review AND c.followed AND p.status = 'ACTIVE' AND p.role = 'OWNER'
           AND public._line_delivery_allowed(c, i.source_type, 'STAFF_NOTICE');
    END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. policies.line without notify and staffReminders (as 20261202100000 otherwise)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._line_policy_check(p_line jsonb)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
    v_ints  jsonb := '{"linkCodeTtlMinutes": [2, 60], "linkMaxFailures": [3, 10],
                       "linkLockMinutes": [5, 1440], "linkGlobalMaxFailures": [10, 200],
                       "linkInviteTtlHours": [1, 720], "acceptTimeoutMinutes": [0, 1440],
                       "reminderHour": [0, 23], "interactionMaxPerMinute": [1, 120], "interactionDuplicateSeconds": [1, 60], "inquiryMaxPerWindow": [1, 60], "inquiryWindowMinutes": [1, 60], "registerCooldownMinutes": [1, 1440], "ownerNoticeCooldownMinutes": [1, 1440], "abuseStrikeLimit": [1, 20], "abuseWindowMinutes": [1, 1440], "abuseSuspendMinutes": [1, 1440]}'::jsonb;
    v_rule_ints jsonb := '{"daysBefore": [0, 30], "repeatDays": [0, 30], "leadMinutes": [5, 4320]}'::jsonb;
    v_rules text[] := ARRAY['RENTAL_DUE_SOON', 'RENTAL_DUE_TODAY', 'RENTAL_OVERDUE', 'PAYMENT_DUE', 'APPOINTMENT_DUE'];
    v_key   text;
    v_val   jsonb;
    v_sub   text;
    v_subv  jsonb;
    v_f     text;
    v_fv    jsonb;
    v_vars  text[];
    v_ph    text[];
    v_num   numeric;
BEGIN
    IF p_line IS NULL OR p_line = 'null'::jsonb THEN
        RETURN;
    END IF;
    IF jsonb_typeof(p_line) <> 'object' THEN
        RAISE EXCEPTION 'INVALID_POLICY: line' USING ERRCODE = '22023';
    END IF;
    FOR v_key, v_val IN SELECT * FROM jsonb_each(p_line) LOOP
        IF v_ints ? v_key THEN
            IF jsonb_typeof(v_val) <> 'number' THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.%', v_key USING ERRCODE = '22023';
            END IF;
            v_num := (v_val #>> '{}')::numeric;
            IF v_num <> trunc(v_num)
               OR v_num NOT BETWEEN (v_ints -> v_key ->> 0)::numeric AND (v_ints -> v_key ->> 1)::numeric THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.%', v_key USING ERRCODE = '22023';
            END IF;
        ELSIF v_key = 'abuseAutoSuspend' THEN
            IF jsonb_typeof(v_val) <> 'boolean' THEN RAISE EXCEPTION 'INVALID_POLICY: line.abuseAutoSuspend' USING ERRCODE = '22023'; END IF;
        ELSIF v_key = 'ownerCommands' THEN
            IF jsonb_typeof(v_val) <> 'boolean' THEN RAISE EXCEPTION 'INVALID_POLICY: line.ownerCommands' USING ERRCODE = '22023'; END IF;
        ELSIF v_key = 'customerStages' THEN
            IF jsonb_typeof(v_val) <> 'object' THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.%', v_key USING ERRCODE = '22023';
            END IF;
            FOR v_sub, v_subv IN SELECT * FROM jsonb_each(v_val) LOOP
                IF v_sub !~ '^[A-Z][A-Z0-9_]{1,59}$' OR jsonb_typeof(v_subv) <> 'boolean' THEN
                    RAISE EXCEPTION 'INVALID_POLICY: line.%.%', v_key, left(v_sub, 60) USING ERRCODE = '22023';
                END IF;
            END LOOP;
        ELSIF v_key = 'friend' THEN
            IF jsonb_typeof(v_val) <> 'object' THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.friend' USING ERRCODE = '22023';
            END IF;
            FOR v_sub, v_subv IN SELECT * FROM jsonb_each(v_val) LOOP
                IF NOT (v_sub = ANY (ARRAY['welcome', 'notifyOwner'])) OR jsonb_typeof(v_subv) <> 'boolean' THEN
                    RAISE EXCEPTION 'INVALID_POLICY: line.friend.%', left(v_sub, 60) USING ERRCODE = '22023';
                END IF;
            END LOOP;
        ELSIF v_key = 'catalog' THEN
            IF jsonb_typeof(v_val) <> 'object' THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.catalog' USING ERRCODE = '22023';
            END IF;
            FOR v_sub, v_subv IN SELECT * FROM jsonb_each(v_val) LOOP
                IF v_sub <> 'showPrice' OR jsonb_typeof(v_subv) <> 'boolean' THEN
                    RAISE EXCEPTION 'INVALID_POLICY: line.catalog.%', left(v_sub, 60) USING ERRCODE = '22023';
                END IF;
            END LOOP;
        ELSIF v_key = 'register' THEN
            IF jsonb_typeof(v_val) <> 'object' THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.register' USING ERRCODE = '22023';
            END IF;
            FOR v_sub, v_subv IN SELECT * FROM jsonb_each(v_val) LOOP
                IF v_sub IN ('notifyOwner', 'notifyApproved', 'notifyRejected') THEN
                    IF jsonb_typeof(v_subv) <> 'boolean' THEN
                        RAISE EXCEPTION 'INVALID_POLICY: line.register.%', v_sub USING ERRCODE = '22023';
                    END IF;
                ELSIF v_sub = 'privacy' THEN
                    IF jsonb_typeof(v_subv) <> 'string' OR btrim(v_subv #>> '{}') = '' OR length(v_subv #>> '{}') > 1000 THEN
                        RAISE EXCEPTION 'INVALID_POLICY: line.register.privacy' USING ERRCODE = '22023';
                    END IF;
                ELSIF v_sub = 'required' THEN
                    IF jsonb_typeof(v_subv) <> 'object' THEN
                        RAISE EXCEPTION 'INVALID_POLICY: line.register.required' USING ERRCODE = '22023';
                    END IF;
                    FOR v_f, v_fv IN SELECT * FROM jsonb_each(v_subv) LOOP
                        IF NOT (v_f = ANY (ARRAY['province', 'district', 'subdistrict', 'address', 'postcode']))
                           OR jsonb_typeof(v_fv) <> 'boolean' THEN
                            RAISE EXCEPTION 'INVALID_POLICY: line.register.required.%', left(v_f, 40) USING ERRCODE = '22023';
                        END IF;
                    END LOOP;
                ELSE
                    RAISE EXCEPTION 'INVALID_POLICY: line.register.% unknown', left(v_sub, 60) USING ERRCODE = '22023';
                END IF;
            END LOOP;
        ELSIF v_key = 'reminders' THEN
            IF jsonb_typeof(v_val) <> 'object' THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.reminders' USING ERRCODE = '22023';
            END IF;
            FOR v_sub, v_subv IN SELECT * FROM jsonb_each(v_val) LOOP
                IF NOT (v_sub = ANY (v_rules)) OR jsonb_typeof(v_subv) <> 'object' THEN
                    RAISE EXCEPTION 'INVALID_POLICY: line.reminders.%', left(v_sub, 60) USING ERRCODE = '22023';
                END IF;
                FOR v_f, v_fv IN SELECT * FROM jsonb_each(v_subv) LOOP
                    IF v_f = 'enabled' THEN
                        IF jsonb_typeof(v_fv) <> 'boolean' THEN
                            RAISE EXCEPTION 'INVALID_POLICY: line.reminders.%.%', v_sub, v_f USING ERRCODE = '22023';
                        END IF;
                    ELSIF v_rule_ints ? v_f THEN
                        IF jsonb_typeof(v_fv) <> 'number' THEN
                            RAISE EXCEPTION 'INVALID_POLICY: line.reminders.%.%', v_sub, v_f USING ERRCODE = '22023';
                        END IF;
                        v_num := (v_fv #>> '{}')::numeric;
                        IF v_num <> trunc(v_num)
                           OR v_num NOT BETWEEN (v_rule_ints -> v_f ->> 0)::numeric AND (v_rule_ints -> v_f ->> 1)::numeric THEN
                            RAISE EXCEPTION 'INVALID_POLICY: line.reminders.%.%', v_sub, v_f USING ERRCODE = '22023';
                        END IF;
                    ELSE
                        RAISE EXCEPTION 'INVALID_POLICY: line.reminders.%.% unknown', v_sub, left(v_f, 40) USING ERRCODE = '22023';
                    END IF;
                END LOOP;
            END LOOP;
        ELSIF v_key = 'templates' THEN
            IF jsonb_typeof(v_val) <> 'object' THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.templates' USING ERRCODE = '22023';
            END IF;
            FOR v_sub, v_subv IN SELECT * FROM jsonb_each(v_val) LOOP
                v_vars := public._line_template_vars(v_sub);
                IF v_vars IS NULL OR jsonb_typeof(v_subv) <> 'string'
                   OR btrim(v_subv #>> '{}') = '' OR length(v_subv #>> '{}') > 5000 THEN
                    RAISE EXCEPTION 'INVALID_POLICY: line.templates.%', left(v_sub, 60) USING ERRCODE = '22023';
                END IF;
                FOR v_ph IN SELECT regexp_matches(v_subv #>> '{}', '\{([^{}]+)\}', 'g') LOOP
                    IF NOT (v_ph[1] = ANY (v_vars)) THEN
                        RAISE EXCEPTION 'INVALID_POLICY: line.templates.% placeholder', v_sub USING ERRCODE = '22023';
                    END IF;
                END LOOP;
            END LOOP;
        ELSIF v_key IN ('ownerAlerts', 'customerAlerts', 'staffAlerts') THEN
            -- { enabled: boolean } (default on). ownerAlerts: the owner's LINE notices; customerAlerts: the customers'
            -- automatic due-date reminders; staffAlerts: every automatic LINE notice to staff (2026-12-02)
            IF jsonb_typeof(v_val) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_each(v_val) x WHERE x.key <> 'enabled' OR jsonb_typeof(x.value) <> 'boolean') THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.%', v_key USING ERRCODE = '22023';
            END IF;
        ELSIF v_key = 'templateCards' THEN
            -- per message: { format: FLEX | TEXT, title, color #RRGGBB, footer } (owner 2026-11-26)
            IF jsonb_typeof(v_val) <> 'object' THEN
                RAISE EXCEPTION 'INVALID_POLICY: line.templateCards' USING ERRCODE = '22023';
            END IF;
            FOR v_sub, v_subv IN SELECT * FROM jsonb_each(v_val) LOOP
                IF public._line_template_vars(v_sub) IS NULL OR jsonb_typeof(v_subv) <> 'object' THEN
                    RAISE EXCEPTION 'INVALID_POLICY: line.templateCards.%', left(v_sub, 60) USING ERRCODE = '22023';
                END IF;
                FOR v_f, v_fv IN SELECT * FROM jsonb_each(v_subv) LOOP
                    IF jsonb_typeof(v_fv) <> 'string'
                       OR (v_f = 'format' AND NOT ((v_fv #>> '{}') = ANY (ARRAY['FLEX', 'TEXT'])))
                       OR (v_f = 'title' AND length(v_fv #>> '{}') > 60)
                       OR (v_f = 'footer' AND length(v_fv #>> '{}') > 300)
                       OR (v_f = 'color' AND (v_fv #>> '{}') !~ '^#[0-9A-Fa-f]{6}$')
                       OR NOT (v_f = ANY (ARRAY['format', 'title', 'footer', 'color'])) THEN
                        RAISE EXCEPTION 'INVALID_POLICY: line.templateCards.%.%', left(v_sub, 60), left(v_f, 40) USING ERRCODE = '22023';
                    END IF;
                END LOOP;
            END LOOP;
        ELSE
            RAISE EXCEPTION 'INVALID_POLICY: line.% unknown', left(v_key, 60) USING ERRCODE = '22023';
        END IF;
    END LOOP;
END;
$$;

UPDATE public.store_settings
   SET policies = policies #- '{line,notify}' #- '{line,staffReminders}'
 WHERE singleton AND (policies #> '{line,notify}' IS NOT NULL OR policies #> '{line,staffReminders}' IS NOT NULL);

-- ----------------------------------------------------------------------------
-- 6. Grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public._line_alert_due_keys(), public._line_staff_alert_types(), public._line_owner_alert_types(),
    public._line_alert_prefs_check(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.line_alert_people(text), public.line_alert_prefs_save(text, uuid, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.line_alert_people(text), public.line_alert_prefs_save(text, uuid, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.line_notification_recipients(uuid), public.line_notifications_claim(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_notification_recipients(uuid), public.line_notifications_claim(integer) TO service_role;
REVOKE ALL ON FUNCTION public._line_team_reminder_rows(boolean) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
