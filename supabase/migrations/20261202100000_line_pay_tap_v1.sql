-- LINE pay: the customer's "ชำระเงิน" tap is a waiting item too (owner 2026-12-02).
--   1. The shop sends the bill / bill card.
--   2. The customer opens the pay form (ชำระเงิน): the system records it once per bill and LINE while it waits and
--      tells the shop in the app, so a member checks the bank even when no picture comes.
--   3. The customer attaches a slip: the same waiting item gets the picture (or a new one when none waits); the shop
--      is told as before.
--   4. A member checks and approves (money in, the bill's status follows, LINE answers) or rejects: unchanged.
-- A waiting item without a picture = line_payment_slips row with image_path NULL. No existing row is changed.
-- Also removes the automatic slip check (EasySlip): its functions, Vault key, result columns and policy key.
BEGIN;

ALTER TABLE public.line_payment_slips ALTER COLUMN image_path DROP NOT NULL;

-- 2. The pay form was opened. Returns {result: OK | NOT_FOUND | SUSPENDED | NOT_PAYABLE, slip_id, created}.
CREATE OR REPLACE FUNCTION public.line_pay_tap(p_line_user_id text, p_bill_id uuid)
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
    -- one waiting item per bill and LINE (opening the form again adds nothing)
    SELECT s.id INTO v_id FROM public.line_payment_slips s
     WHERE s.bill_id = p_bill_id AND s.contact_id = v_c.id AND s.status = 'PENDING'
     ORDER BY s.created_at LIMIT 1;
    IF v_id IS NOT NULL THEN
        RETURN jsonb_build_object('result', 'OK', 'slip_id', v_id, 'created', false);
    END IF;
    INSERT INTO public.line_payment_slips (bill_id, contact_id, customer_id, amount, image_path)
    VALUES (p_bill_id, v_c.id, v_c.customer_id, v_b.balance_due, NULL)
    RETURNING id INTO v_id;
    SELECT c.name INTO v_name FROM public.customers c WHERE c.id = v_c.customer_id;
    PERFORM public._audit_line(NULL, 'LINE_PAY_TAP', 'BILL', p_bill_id,
                               jsonb_build_object('slip_id', v_id, 'balance_due', v_b.balance_due, 'contact_id', v_c.id));
    FOR v_owner IN SELECT p.id FROM public.profiles p WHERE p.role = 'OWNER' AND p.status = 'ACTIVE' LOOP
        PERFORM public._notify('LINE_PAY_TAP:' || v_id || ':' || v_owner.id, 'LINE_SLIP', 'WARNING', v_owner.id, NULL, 'BILL', p_bill_id,
                               'ลูกค้ากดชำระเงินทาง LINE รอตรวจ',
                               COALESCE(v_name, '-') || ' · บิล ' || COALESCE(v_b.bill_no, '-') || ' · ยอดค้าง '
                               || to_char(v_b.balance_due, 'FM999,999,990.00') || ' บาท');
    END LOOP;
    RETURN jsonb_build_object('result', 'OK', 'slip_id', v_id, 'created', true);
END;
$$;
REVOKE ALL ON FUNCTION public.line_pay_tap(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_pay_tap(text, uuid) TO service_role;

-- 3. A slip from the pay form (as 20261125100000): the waiting item of this bill and LINE without a picture gets
-- the picture and the amount; otherwise a new item. The picture is already in the bucket.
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
        ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
    RETURN jsonb_build_object('result', 'OK', 'slip_id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.line_slip_submit(text, uuid, numeric, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_slip_submit(text, uuid, numeric, text, jsonb) TO service_role;

-- Pay form (as 20261125100000): "slips sent" leaves out a tap that still waits without a picture.
CREATE OR REPLACE FUNCTION public.line_pay_form(p_line_user_id text, p_bill_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c   public.line_contacts%ROWTYPE;
    v_b   public.bills%ROWTYPE;
    v_bp  jsonb;
BEGIN
    PERFORM public._line_require_server();
    IF public._line_user_blocked(p_line_user_id, 'GENERAL') THEN
        RETURN jsonb_build_object('result', 'SUSPENDED');
    END IF;
    v_c := public._line_pay_contact(p_line_user_id, p_bill_id);
    IF v_c.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    SELECT * INTO v_b FROM public.bills WHERE id = p_bill_id;
    SELECT s.policies -> 'business_profile' INTO v_bp FROM public.store_settings s WHERE s.singleton;
    RETURN jsonb_build_object(
        'result', 'OK',
        'bill', jsonb_build_object('id', v_b.id, 'bill_no', v_b.bill_no, 'status', v_b.status,
                                   'grand_total', v_b.grand_total, 'balance_due', v_b.balance_due,
                                   'payable', v_b.status IN ('CONFIRMED', 'ACTIVE') AND v_b.balance_due > 0),
        'customer', (SELECT c.name FROM public.customers c WHERE c.id = v_c.customer_id),
        'shop', jsonb_build_object(
            'name', (SELECT NULLIF(btrim(s.company_name), '') FROM public.store_settings s WHERE s.singleton),
            'promptpay', NULLIF(btrim(COALESCE(v_bp ->> 'promptPayValue', '')), ''),
            'promptpay_type', NULLIF(btrim(COALESCE(v_bp ->> 'promptPayType', '')), ''),
            'bank', NULLIF(btrim(COALESCE(v_bp ->> 'bankName', '')), ''),
            'account_name', NULLIF(btrim(COALESCE(v_bp ->> 'bankAccountName', '')), ''),
            'account_no', NULLIF(btrim(COALESCE(v_bp ->> 'bankAccountNumber', '')), '')),
        'slips', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('amount', x.amount, 'status', x.status, 'created_at', x.created_at,
                                                'approved_amount', x.approved_amount, 'reject_reason', x.reject_reason)
                             ORDER BY x.created_at DESC)
              FROM (SELECT * FROM public.line_payment_slips s
                     WHERE s.bill_id = p_bill_id AND s.contact_id = v_c.id
                       AND NOT (s.status = 'PENDING' AND s.image_path IS NULL)
                     ORDER BY s.created_at DESC LIMIT 10) x), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.line_pay_form(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_pay_form(text, uuid) TO service_role;

-- ----------------------------------------------------------------------------
-- Automatic slip check (EasySlip, 20261126100000) removed (owner 2026-12-02): the shop checks every slip itself.
-- ----------------------------------------------------------------------------
UPDATE public.store_settings SET policies = policies #- '{line,slipCheck}'
 WHERE singleton AND policies #> '{line,slipCheck}' IS NOT NULL;

-- the line settings check without slipCheck (as 20261128163604 otherwise)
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
        ELSIF v_key IN ('notify', 'customerStages') THEN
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
        ELSIF v_key IN ('reminders', 'staffReminders') THEN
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
            -- { enabled: boolean } (default on). ownerAlerts: the owner gets every notice; customerAlerts / staffAlerts:
            -- the automatic due-date reminders of customers / staff (owner 2026-11-28)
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

-- owner's LINE menu: waiting slips say whether a picture came (was: the check result)
CREATE OR REPLACE FUNCTION public.line_menu_owner(p_line_user_id text, p_what text)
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
    v := public._line_menu_contact(p_line_user_id, ARRAY['OWNER']);
    IF v.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_ALLOWED');
    END IF;
    IF p_what = 'SUMMARY' THEN
        RETURN jsonb_build_object(
            'result', 'OK',
            'date', v_today,
            'by_method', COALESCE((SELECT jsonb_agg(jsonb_build_object('method', m.method, 'amount', m.amount) ORDER BY m.amount DESC)
                                     FROM (SELECT x.method, sum(x.amount) AS amount FROM public._line_income_today(v_today) x
                                            GROUP BY x.method) m), '[]'::jsonb),
            'income', (SELECT COALESCE(sum(x.amount), 0) FROM public._line_income_today(v_today) x),
            'new_bills', (SELECT count(*) FROM public.bills b
                           WHERE b.confirmed_at IS NOT NULL AND public._local_date(b.confirmed_at) = v_today
                             AND b.status NOT IN ('DRAFT', 'CANCELLED', 'VOID')),
            'owed', (SELECT COALESCE(sum(b.balance_due), 0) FROM public.bills b WHERE b.status IN ('CONFIRMED', 'ACTIVE')));
    ELSIF p_what = 'SLIPS' THEN
        RETURN jsonb_build_object(
            'result', 'OK',
            'count', (SELECT count(*) FROM public.line_payment_slips s WHERE s.status = 'PENDING'),
            'rows', COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                           'bill_no', b.bill_no, 'customer_name', cu.name, 'amount', x.amount, 'created_at', x.created_at,
                           'has_picture', x.image_path IS NOT NULL) ORDER BY x.created_at)
                  FROM (SELECT * FROM public.line_payment_slips s WHERE s.status = 'PENDING' ORDER BY s.created_at LIMIT 10) x
                  JOIN public.bills b ON b.id = x.bill_id
                  LEFT JOIN public.customers cu ON cu.id = x.customer_id), '[]'::jsonb));
    ELSIF p_what = 'REGISTER' THEN
        RETURN jsonb_build_object(
            'result', 'OK',
            'count', (SELECT count(*) FROM public.line_contacts c WHERE c.register_status IN ('PENDING', 'PHONE_TAKEN', 'DUPLICATE')),
            'rows', COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                           'name', COALESCE(NULLIF(btrim(x.typed_name), ''), x.display_name), 'phone', x.typed_phone,
                           'at', x.updated_at) ORDER BY x.updated_at)
                  FROM (SELECT * FROM public.line_contacts c
                         WHERE c.register_status IN ('PENDING', 'PHONE_TAKEN', 'DUPLICATE')
                         ORDER BY c.updated_at LIMIT 10) x), '[]'::jsonb));
    END IF;
    RETURN jsonb_build_object('result', 'INVALID_INPUT');
END;
$$;
REVOKE ALL ON FUNCTION public.line_menu_owner(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_menu_owner(text, text) TO service_role;

-- สลิปรอตรวจ: as 20261125100000 (no check result)
CREATE OR REPLACE FUNCTION public.line_slips_list(p_status text DEFAULT 'PENDING', p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_status text := CASE WHEN p_status IN ('PENDING', 'APPROVED', 'REJECTED') THEN p_status END;
BEGIN
    PERFORM public._require_active_member();
    PERFORM public._require_menu('bills');
    RETURN jsonb_build_object(
        'counts', (SELECT jsonb_build_object(
                       'PENDING', count(*) FILTER (WHERE s.status = 'PENDING'),
                       'APPROVED', count(*) FILTER (WHERE s.status = 'APPROVED'),
                       'REJECTED', count(*) FILTER (WHERE s.status = 'REJECTED'))
                     FROM public.line_payment_slips s),
        'rows', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', x.id, 'bill_id', x.bill_id, 'bill_no', b.bill_no, 'balance_due', b.balance_due, 'bill_status', b.status,
                       'customer_name', cu.name, 'line_name', lc.display_name, 'amount', x.amount, 'status', x.status,
                       'approved_amount', x.approved_amount, 'reject_reason', x.reject_reason, 'image_path', x.image_path,
                       'created_at', x.created_at, 'decided_at', x.decided_at,
                       'decided_by', COALESCE(NULLIF(pr.display_name, ''), pr.username)) ORDER BY x.created_at DESC)
              FROM (SELECT * FROM public.line_payment_slips s
                     WHERE v_status IS NULL OR s.status = v_status
                     ORDER BY s.created_at DESC
                     LIMIT least(greatest(COALESCE(p_limit, 25), 1), 100) OFFSET greatest(COALESCE(p_offset, 0), 0)) x
              JOIN public.bills b ON b.id = x.bill_id
              LEFT JOIN public.customers cu ON cu.id = x.customer_id
              LEFT JOIN public.line_contacts lc ON lc.id = x.contact_id
              LEFT JOIN public.profiles pr ON pr.id = x.decided_by), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.line_slips_list(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.line_slips_list(text, integer, integer) TO authenticated;


DROP FUNCTION IF EXISTS public.line_slip_check_save(uuid, text, text, jsonb);
DROP FUNCTION IF EXISTS public.line_slip_check_key();
DROP FUNCTION IF EXISTS public.line_slip_check_key_status();
DROP FUNCTION IF EXISTS public.line_slip_check_key_set(text);
DROP FUNCTION IF EXISTS public.line_slip_check_key_clear();
DO $vault$
BEGIN
    IF to_regnamespace('vault') IS NOT NULL THEN
        DELETE FROM vault.secrets WHERE name = 'slip_check_api_key';
    END IF;
END;
$vault$;
DROP INDEX IF EXISTS public.line_payment_slips_check_ref_idx;
ALTER TABLE public.line_payment_slips
    DROP COLUMN IF EXISTS check_status,
    DROP COLUMN IF EXISTS check_detail,
    DROP COLUMN IF EXISTS check_ref,
    DROP COLUMN IF EXISTS checked_at;

COMMIT;
