-- นัดหมายทาง LINE (owner 2026-12-04): a talk in the chat, no form.
--   1. Anyone who added the shop's LINE presses นัดหมาย in the chat menu: the chat asks for the day and time, the delivery
--      place and a phone number (one message).
--   2. The next text they send within 30 minutes of that press is the request: kept on that person's page (คนใน LINE) and
--      the shop is told (LINE_APPOINT, in the app; on LINE by each person's own switch). The chat says the shop will call.
--   3. The shop calls the customer. Nothing is put in the calendar and nothing is booked here.
-- The press is the line_messages row the webhook already keeps (POSTBACK, text = the button's data). Run after
-- 20261203150000. No existing row is changed.
BEGIN;

CREATE TABLE IF NOT EXISTS public.line_appointment_requests (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    contact_id   uuid NOT NULL REFERENCES public.line_contacts (id) ON DELETE RESTRICT,
    customer_id  uuid REFERENCES public.customers (id) ON DELETE RESTRICT,
    body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS line_appointment_requests_contact_idx ON public.line_appointment_requests (contact_id, created_at DESC);
ALTER TABLE public.line_appointment_requests ENABLE ROW LEVEL SECURITY;
-- read and written through the functions below only
REVOKE ALL ON TABLE public.line_appointment_requests FROM PUBLIC, anon, authenticated;

-- the new notice (as 20261203120000, plus LINE_APPOINT)
CREATE OR REPLACE FUNCTION public._line_staff_alert_types()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT ARRAY['DELIVERY_DUE', 'LOW_STOCK', 'JOB_STEP', 'JOB_ACCEPT_LATE', 'LINE_PAY_TAP', 'LINE_SLIP',
                 'LINE_RETURN_REQUEST', 'LINE_REGISTER_PENDING', 'LINE_FRIEND_NEW', 'LINE_IMAGE', 'LINE_APPOINT'];
$$;
CREATE OR REPLACE FUNCTION public._line_owner_alert_types()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT ARRAY['DELIVERY_DUE', 'LOW_STOCK', 'JOB_STEP', 'JOB_ACCEPT_LATE', 'LINE_REGISTER_PENDING', 'LINE_PAY_TAP', 'LINE_FRIEND_NEW',
                 'LINE_IMAGE', 'LINE_APPOINT'];
$$;

-- A text from the chat: the appointment details when this person pressed นัดหมาย (p_marker = that button's data) in the
-- last 30 minutes and has not answered that press yet; otherwise NOT_WAITING and the text is ordinary chat.
CREATE OR REPLACE FUNCTION public.line_appointment_request(p_line_user_id text, p_text text, p_marker text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c      public.line_contacts%ROWTYPE;
    v_body   text := left(btrim(COALESCE(p_text, '')), 1000);
    v_press  timestamptz;
    v_id     uuid;
    v_who    text;
    v_owner  record;
BEGIN
    PERFORM public._line_require_server();
    IF p_marker IS NULL OR length(p_marker) NOT BETWEEN 1 AND 300 THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    SELECT * INTO v_c FROM public.line_contacts c WHERE c.line_user_id = p_line_user_id FOR UPDATE;
    IF v_c.id IS NULL OR public._line_user_blocked(p_line_user_id, 'GENERAL') THEN
        RETURN jsonb_build_object('result', 'NOT_WAITING');
    END IF;
    SELECT max(m.event_at) INTO v_press FROM public.line_messages m
     WHERE m.contact_id = v_c.id AND m.direction = 'IN' AND m.message_type = 'POSTBACK'
       AND m.text = p_marker AND m.event_at > now() - interval '30 minutes';
    IF v_press IS NULL
       OR EXISTS (SELECT 1 FROM public.line_appointment_requests r WHERE r.contact_id = v_c.id AND r.created_at >= v_press) THEN
        RETURN jsonb_build_object('result', 'NOT_WAITING');
    END IF;
    IF v_body = '' THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    INSERT INTO public.line_appointment_requests (contact_id, customer_id, body)
    VALUES (v_c.id, v_c.customer_id, v_body)
    RETURNING id INTO v_id;
    SELECT COALESCE(cu.name, NULLIF(v_c.display_name, ''), 'ไม่ทราบชื่อ') INTO v_who
      FROM (SELECT 1) x LEFT JOIN public.customers cu ON cu.id = v_c.customer_id;
    FOR v_owner IN SELECT p.id FROM public.profiles p WHERE p.role = 'OWNER' AND p.status = 'ACTIVE' LOOP
        PERFORM public._notify('LINE_APPOINT:' || v_id || ':' || v_owner.id, 'LINE_APPOINT', 'WARNING', v_owner.id, NULL,
                               'LINE_CONTACT', v_c.id, 'ลูกค้าขอนัดหมายทาง LINE', left(v_who || ' · ' || v_body, 500));
    END LOOP;
    PERFORM public._audit_line(NULL, 'LINE_APPOINT_REQUEST', 'LINE_CONTACT', v_c.id, jsonb_build_object('request_id', v_id));
    RETURN jsonb_build_object('result', 'OK', 'id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION public.line_appointment_request(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_appointment_request(text, text, text) TO service_role;

-- The shop's page of one LINE person: the appointment requests they sent (newest first). Same readers as the pictures.
CREATE OR REPLACE FUNCTION public.line_appointment_requests_list(p_contact_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT (public.is_owner() OR public.has_menu('bills')) THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', r.id, 'body', r.body, 'created_at', r.created_at) ORDER BY r.created_at DESC)
          FROM (SELECT * FROM public.line_appointment_requests WHERE contact_id = p_contact_id ORDER BY created_at DESC LIMIT 20) r), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.line_appointment_requests_list(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.line_appointment_requests_list(uuid) TO authenticated;

-- Message texts the owner may reword (as 20261129100000, plus APPOINT_ASK / APPOINT_RECEIVED)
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
        WHEN 'APPOINT_ASK'              THEN ARRAY[]::text[]
        WHEN 'APPOINT_RECEIVED'         THEN ARRAY['ชื่อร้าน']
        WHEN 'MENU_NOTHING'             THEN ARRAY[]::text[]
        WHEN 'MENU_NOT_ALLOWED'         THEN ARRAY[]::text[]
    END;
$$;

COMMIT;
