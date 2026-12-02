-- LINE (owner 2026-12-02):
--   1. แจ้งเตือนเจ้าของ: a switch for every notice, with its own lead time / repeat, like the staff pages. The owner's
--      switches live in line_alert_prefs (profile_id = the owner); an owner who never saved them gets everything (as before).
--      The in-app due-date notices (นัดหมาย / ใกล้ครบกำหนดคืน / เลยกำหนด / ครบกำหนดชำระ) no longer also go to the owner's
--      LINE: the owner's due-date LINE notices follow the owner's own lead times (they came twice before).
--      ลูกค้าแนบสลิป and ลูกค้าขอนัดส่งคืน (their own owner message) follow the owner's switches and the main switch too.
--   2. ประวัติ › การตรวจสอบ: the audit list also gives the details as data, so the page can show them in Thai.
-- Run after 20261202120000. No row is changed.
BEGIN;

-- the owner's switches; nobody saved them = every notice on, standard lead times
CREATE OR REPLACE FUNCTION public._line_owner_alerts(p_profile uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE((SELECT a.alerts FROM public.line_alert_prefs a WHERE a.profile_id = p_profile),
                    (SELECT jsonb_object_agg(k, '{"enabled": true}'::jsonb)
                       FROM unnest(public._line_alert_due_keys() || public._line_staff_alert_types()) k));
$$;

CREATE OR REPLACE FUNCTION public._line_owner_wants(p_profile uuid, p_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE((public._line_owner_alerts(p_profile) -> p_key ->> 'enabled')::boolean, false);
$$;

-- in-app notices that may reach the owner's LINE (each by the owner's own switch); due dates go by the timed round
CREATE OR REPLACE FUNCTION public._line_owner_alert_types()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT ARRAY['DELIVERY_DUE', 'LOW_STOCK', 'JOB_STEP', 'JOB_ACCEPT_LATE', 'LINE_REGISTER_PENDING', 'LINE_PAY_TAP', 'LINE_FRIEND_NEW'];
$$;

-- the pages: OWNERS = the owner(s) with a confirmed LINE (as 20261202120000 otherwise)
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
    ELSIF p_group = 'OWNERS' THEN
        -- the owner's own switches; nobody saved them yet = everything on (as before)
        RETURN COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', p.id, 'code', p.role::text, 'name', COALESCE(NULLIF(btrim(p.display_name), ''), p.username),
                       'line_name', c.display_name, 'alerts', public._line_owner_alerts(p.id))
                       ORDER BY lower(COALESCE(NULLIF(btrim(p.display_name), ''), p.username)))
              FROM public.line_contacts c
              JOIN public.profiles p ON p.id = c.profile_id
             WHERE c.status = 'LINKED' AND NOT c.needs_review AND p.status = 'ACTIVE' AND p.role = 'OWNER'), '[]'::jsonb);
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
    ELSIF p_group = 'OWNERS' THEN
        IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_id AND p.status = 'ACTIVE' AND p.role = 'OWNER') THEN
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
    PERFORM public._audit('LINE_ALERT_PREFS_SAVE', CASE WHEN p_group = 'STAFF' THEN 'SHOP_STAFF' ELSE 'PROFILE' END, p_id,
                          NULL, jsonb_build_object('alerts', v_row.alerts), NULL, NULL, false, NULL, NULL, 'LINE');
    RETURN v_row.alerts;
END;
$$;

-- in-app notices: the owner by the owner's own switches (as 20261202120000 otherwise)
CREATE OR REPLACE FUNCTION public.line_notification_recipients(p_notification_id uuid)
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
                OR (v_n.recipient_menu IS NOT NULL AND public._member_has_menu(c.profile_id, v_n.recipient_menu)))
           AND public._line_owner_wants(p.id, v_n.event_type);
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

-- due dates: the owner by the owner's own switches and lead times (as 20261202120000 otherwise)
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
          FROM public.line_contacts c
          JOIN public.profiles p ON p.id = c.profile_id
          CROSS JOIN LATERAL public._line_reminder_items(public._line_owner_alerts(p.id), p_auto) i
         WHERE c.status = 'LINKED' AND NOT c.needs_review AND c.followed AND p.status = 'ACTIVE' AND p.role = 'OWNER'
           AND public._line_delivery_allowed(c, i.source_type, 'STAFF_NOTICE');
    END IF;
END;
$$;

-- customer sent a slip: the owner's LINE message follows the owner's switches (as 20261202100000 otherwise)
CREATE OR REPLACE FUNCTION public.line_slip_submit(p_line_user_id text, p_bill_id uuid, p_amount numeric, p_path text, p_owner_messages jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c     public.line_contacts%ROWTYPE;
    v_b     public.bills%ROWTYPE;
    v_id    uuid;
    v_name  text;
    v_owner record;
BEGIN
    PERFORM public._line_require_server();
    IF public._line_user_blocked(p_line_user_id, 'GENERAL') THEN
        RETURN jsonb_build_object('result', 'SUSPENDED');
    END IF;
    v_c := public._line_pay_contact(p_line_user_id, p_bill_id);
    IF v_c.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    SELECT * INTO v_b FROM public.bills WHERE id = p_bill_id FOR UPDATE;
    IF v_b.status NOT IN ('CONFIRMED', 'ACTIVE') OR v_b.balance_due <= 0 THEN
        RETURN jsonb_build_object('result', 'NOT_PAYABLE');
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 OR round(p_amount, 2) <> p_amount OR p_amount > v_b.balance_due
       OR p_path IS NULL OR p_path !~ ('^' || p_bill_id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$') THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    SELECT s.id INTO v_id FROM public.line_payment_slips s
     WHERE s.bill_id = p_bill_id AND s.contact_id = v_c.id AND s.status = 'PENDING' AND s.image_path IS NULL
     ORDER BY s.created_at LIMIT 1
       FOR UPDATE;
    IF v_id IS NOT NULL THEN
        UPDATE public.line_payment_slips SET amount = p_amount, image_path = p_path WHERE id = v_id;
    ELSE
        IF (SELECT count(*) FROM public.line_payment_slips s WHERE s.bill_id = p_bill_id AND s.status = 'PENDING') >= 5 THEN
            RETURN jsonb_build_object('result', 'TOO_MANY');
        END IF;
        INSERT INTO public.line_payment_slips (bill_id, contact_id, customer_id, amount, image_path)
        VALUES (p_bill_id, v_c.id, v_c.customer_id, p_amount, p_path)
        RETURNING id INTO v_id;
    END IF;
    SELECT c.name INTO v_name FROM public.customers c WHERE c.id = v_c.customer_id;
    PERFORM public._audit_line(NULL, 'LINE_SLIP_SUBMIT', 'BILL', p_bill_id,
                               jsonb_build_object('slip_id', v_id, 'amount', p_amount, 'contact_id', v_c.id));
    FOR v_owner IN SELECT p.id FROM public.profiles p WHERE p.role = 'OWNER' AND p.status = 'ACTIVE' LOOP
        PERFORM public._notify('LINE_SLIP:' || v_id || ':' || v_owner.id, 'LINE_SLIP', 'WARNING', v_owner.id, NULL, 'BILL', p_bill_id,
                               'ลูกค้าแนบสลิปทาง LINE รอตรวจ',
                               COALESCE(v_name, '-') || ' · บิล ' || COALESCE(v_b.bill_no, '-') || ' · '
                               || to_char(p_amount, 'FM999,999,990.00') || ' บาท');
    END LOOP;
    IF public._line_messages_valid(p_owner_messages)
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_owner_messages) m WHERE m ->> 'type' <> 'text') THEN
        INSERT INTO public.line_deliveries (contact_id, source_type, source_id, template_key, messages, dedupe_key)
        SELECT c.id, 'BILL', p_bill_id, 'SLIP_OWNER_NEW', p_owner_messages, 'SLIP:' || v_id || ':' || c.id
          FROM public.line_contacts c
          JOIN public.profiles p ON p.id = c.profile_id
         WHERE c.status = 'LINKED' AND c.followed AND NOT c.needs_review AND p.role = 'OWNER' AND p.status = 'ACTIVE'
           AND COALESCE((public._policy('line', '{}'::jsonb) -> 'ownerAlerts' ->> 'enabled')::boolean, true)
           AND public._line_owner_wants(p.id, 'LINE_SLIP')
        ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
    RETURN jsonb_build_object('result', 'OK', 'slip_id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.line_slip_submit(text, uuid, numeric, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_slip_submit(text, uuid, numeric, text, jsonb) TO service_role;

-- customer asked to return: the owner's LINE message follows the owner's switches (as 20261126100000 otherwise)
CREATE OR REPLACE FUNCTION public.line_menu_return_request(p_line_user_id text, p_owner_messages jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v      public.line_contacts%ROWTYPE;
    v_bill public.bills%ROWTYPE;
    v_name text;
    v_hour text := to_char(now(), 'YYYYMMDDHH24');
    v_owner record;
BEGIN
    PERFORM public._line_require_server();
    v := public._line_menu_contact(p_line_user_id, ARRAY['CUSTOMER']);
    IF v.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_ALLOWED');
    END IF;
    SELECT b.* INTO v_bill FROM public.bills b
     WHERE b.customer_id = v.customer_id AND b.status IN ('CONFIRMED', 'ACTIVE')
       AND EXISTS (SELECT 1 FROM public.bill_lines l WHERE l.bill_id = b.id AND l.line_mode = 'RENTAL' AND l.obligation_held_here > 0)
     ORDER BY COALESCE(b.confirmed_at, b.created_at) DESC
     LIMIT 1;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NO_BILL');
    END IF;
    SELECT cu.name INTO v_name FROM public.customers cu WHERE cu.id = v.customer_id;
    FOR v_owner IN SELECT p.id FROM public.profiles p WHERE p.role = 'OWNER' AND p.status = 'ACTIVE' LOOP
        PERFORM public._notify('LINE_RETURN:' || v.id || ':' || v_hour || ':' || v_owner.id, 'LINE_RETURN_REQUEST', 'INFO', v_owner.id, NULL,
                               'BILL', v_bill.id, 'ลูกค้าขอนัดส่งคืนสินค้าทาง LINE',
                               COALESCE(v_name, '-') || ' · บิล ' || COALESCE(v_bill.bill_no, '-'));
    END LOOP;
    IF public._line_messages_valid(p_owner_messages)
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_owner_messages) m WHERE m ->> 'type' <> 'text') THEN
        INSERT INTO public.line_deliveries (contact_id, source_type, source_id, template_key, messages, dedupe_key)
        SELECT c.id, 'BILL', v_bill.id, 'RETURN_REQUEST_OWNER', p_owner_messages, 'RETURN:' || v.id || ':' || v_hour || ':' || c.id
          FROM public.line_contacts c
          JOIN public.profiles p ON p.id = c.profile_id
         WHERE c.status = 'LINKED' AND c.followed AND NOT c.needs_review AND p.role = 'OWNER' AND p.status = 'ACTIVE'
           AND COALESCE((public._policy('line', '{}'::jsonb) -> 'ownerAlerts' ->> 'enabled')::boolean, true)
           AND public._line_owner_wants(p.id, 'LINE_RETURN_REQUEST')
        ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
    PERFORM public._audit_line(NULL, 'LINE_RETURN_REQUEST', 'BILL', v_bill.id, jsonb_build_object('contact_id', v.id));
    RETURN jsonb_build_object('result', 'OK', 'bill_id', v_bill.id, 'bill_no', v_bill.bill_no, 'customer_name', v_name);
END;
$$;
REVOKE ALL ON FUNCTION public.line_menu_return_request(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_menu_return_request(text, jsonb) TO service_role;

-- history > audit: the details as data too (as 20261122125629 otherwise)
CREATE OR REPLACE FUNCTION public.line_audit_list(p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_entity uuid DEFAULT NULL)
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
            'id', a.id, 'created_at', a.created_at, 'action', a.action, 'entity_type', a.entity_type, 'entity_id', a.entity_id,
            'result', a.result, 'reason', a.reason,
            'actor', COALESCE(NULLIF(p.display_name, ''), p.username, 'ระบบ'),
            'detail', left(COALESCE(a.after_data::text, ''), 400), 'data', a.after_data) ORDER BY a.created_at DESC)
          FROM (SELECT * FROM public.audit_logs
                 WHERE (action LIKE 'LINE%' OR entity_type = 'LINE_CONTACT')
                   AND (p_entity IS NULL OR entity_id = p_entity)
                 ORDER BY created_at DESC
                 LIMIT least(greatest(COALESCE(p_limit, 50), 1), 100) OFFSET greatest(COALESCE(p_offset, 0), 0)) a
          LEFT JOIN public.profiles p ON p.id = a.actor_id), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public._line_owner_alerts(uuid), public._line_owner_wants(uuid, text), public._line_owner_alert_types()
    FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
