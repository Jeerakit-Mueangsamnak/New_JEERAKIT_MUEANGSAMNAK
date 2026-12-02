-- รูปที่ส่งเข้าแชท LINE ร้าน (owner 2026-12-03): the system knows what a picture in the chat is for.
--   - a linked customer's slip (sent in the chat, or after the ชำระเงิน button) = a slip waiting on สลิปรอตรวจ, the same
--     item as the pay form (a member still approves it; nothing is paid by itself)
--   - the owner's picture = an income / expense entry (saved only when the owner presses บันทึก or fills the form)
--   - any other picture (a house plan, a site photo) is kept on that person's page and the shop is told (LINE_IMAGE)
--   An AI reading (when the shop set it up) only suggests: what the picture is and the amount; without it the chat asks.
--   Pictures live in the private bucket payment-slips under <contact id>/<uuid>.<ext>; the database keeps the address.
-- Run after 20261203090000. No existing row is changed.
BEGIN;

CREATE TABLE IF NOT EXISTS public.line_chat_images (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    contact_id       uuid NOT NULL REFERENCES public.line_contacts (id) ON DELETE RESTRICT,
    line_message_id  text NOT NULL,
    image_path       text NOT NULL,
    kind             text NOT NULL DEFAULT 'UNSORTED',
    reading          jsonb,
    slip_id          uuid REFERENCES public.line_payment_slips (id) ON DELETE RESTRICT,
    finance_doc      text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT line_chat_images_message_key UNIQUE (line_message_id),
    CONSTRAINT line_chat_images_message_check CHECK (line_message_id ~ '^[0-9]{1,30}$'),
    CONSTRAINT line_chat_images_path_check CHECK (image_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'),
    CONSTRAINT line_chat_images_kind_check CHECK (kind IN ('UNSORTED', 'SLIP', 'OTHER', 'FINANCE')),
    CONSTRAINT line_chat_images_reading_check CHECK (reading IS NULL OR (jsonb_typeof(reading) = 'object' AND length(reading::text) <= 2000)),
    CONSTRAINT line_chat_images_slip_check CHECK ((kind = 'SLIP') = (slip_id IS NOT NULL)),
    CONSTRAINT line_chat_images_finance_check CHECK (finance_doc IS NULL OR (kind = 'FINANCE' AND length(finance_doc) <= 40))
);
CREATE INDEX IF NOT EXISTS line_chat_images_contact_idx ON public.line_chat_images (contact_id, created_at DESC);
CREATE INDEX IF NOT EXISTS line_chat_images_slip_idx ON public.line_chat_images (slip_id) WHERE slip_id IS NOT NULL;
ALTER TABLE public.line_chat_images ENABLE ROW LEVEL SECURITY;
-- read and written through the functions below only
REVOKE ALL ON TABLE public.line_chat_images FROM PUBLIC, anon, authenticated;

-- the new notice: a customer / friend sent a picture (in the app; on LINE by each person's own switch)
CREATE OR REPLACE FUNCTION public._line_staff_alert_types()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT ARRAY['DELIVERY_DUE', 'LOW_STOCK', 'JOB_STEP', 'JOB_ACCEPT_LATE', 'LINE_PAY_TAP', 'LINE_SLIP',
                 'LINE_RETURN_REQUEST', 'LINE_REGISTER_PENDING', 'LINE_FRIEND_NEW', 'LINE_IMAGE'];
$$;
CREATE OR REPLACE FUNCTION public._line_owner_alert_types()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT ARRAY['DELIVERY_DUE', 'LOW_STOCK', 'JOB_STEP', 'JOB_ACCEPT_LATE', 'LINE_REGISTER_PENDING', 'LINE_PAY_TAP', 'LINE_FRIEND_NEW', 'LINE_IMAGE'];
$$;

-- A slip of a bill from its own customer's LINE (the pay form and the chat): the waiting item of this bill and LINE
-- without a picture gets the picture and the amount, otherwise a new item; the shop is told. The picture is already in
-- the bucket under <p_prefix>/ (the bill for the pay form, the contact for the chat). Body as 20261202140000.
CREATE OR REPLACE FUNCTION public._line_slip_record(p_c public.line_contacts, p_bill_id uuid, p_amount numeric, p_path text,
                                                    p_prefix uuid, p_owner_messages jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_b     public.bills%ROWTYPE;
    v_id    uuid;
    v_name  text;
    v_owner record;
BEGIN
    SELECT * INTO v_b FROM public.bills WHERE id = p_bill_id FOR UPDATE;
    IF v_b.status NOT IN ('CONFIRMED', 'ACTIVE') OR v_b.balance_due <= 0 THEN
        RETURN jsonb_build_object('result', 'NOT_PAYABLE');
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 OR round(p_amount, 2) <> p_amount OR p_amount > v_b.balance_due
       OR p_path IS NULL OR p_prefix IS NULL OR p_path !~ ('^' || p_prefix::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$') THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    SELECT s.id INTO v_id FROM public.line_payment_slips s
     WHERE s.bill_id = p_bill_id AND s.contact_id = p_c.id AND s.status = 'PENDING' AND s.image_path IS NULL
     ORDER BY s.created_at LIMIT 1
       FOR UPDATE;
    IF v_id IS NOT NULL THEN
        UPDATE public.line_payment_slips SET amount = p_amount, image_path = p_path WHERE id = v_id;
    ELSE
        IF (SELECT count(*) FROM public.line_payment_slips s WHERE s.bill_id = p_bill_id AND s.status = 'PENDING') >= 5 THEN
            RETURN jsonb_build_object('result', 'TOO_MANY');
        END IF;
        INSERT INTO public.line_payment_slips (bill_id, contact_id, customer_id, amount, image_path)
        VALUES (p_bill_id, p_c.id, p_c.customer_id, p_amount, p_path)
        RETURNING id INTO v_id;
    END IF;
    SELECT c.name INTO v_name FROM public.customers c WHERE c.id = p_c.customer_id;
    PERFORM public._audit_line(NULL, 'LINE_SLIP_SUBMIT', 'BILL', p_bill_id,
                               jsonb_build_object('slip_id', v_id, 'amount', p_amount, 'contact_id', p_c.id));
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

-- The pay form's slip (as 20261202140000; the shared part is _line_slip_record)
CREATE OR REPLACE FUNCTION public.line_slip_submit(p_line_user_id text, p_bill_id uuid, p_amount numeric, p_path text, p_owner_messages jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c public.line_contacts%ROWTYPE;
BEGIN
    PERFORM public._line_require_server();
    IF public._line_user_blocked(p_line_user_id, 'GENERAL') THEN
        RETURN jsonb_build_object('result', 'SUSPENDED');
    END IF;
    v_c := public._line_pay_contact(p_line_user_id, p_bill_id);
    IF v_c.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    RETURN public._line_slip_record(v_c, p_bill_id, p_amount, p_path, p_bill_id, p_owner_messages);
END;
$$;

-- Who sent a picture: the kind of person (as the chat menus count it), and for a customer the bills still owed, the
-- bill whose pay form is open without a picture, and whether they pressed ชำระเงิน in the last 30 minutes.
CREATE OR REPLACE FUNCTION public.line_chat_image_who(p_line_user_id text, p_pay_marker text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c       public.line_contacts%ROWTYPE;
    v_kind    text;
    v_waiting uuid;
    v_paying  boolean := false;
    v_bills   jsonb := '[]'::jsonb;
    v_name    text;
BEGIN
    PERFORM public._line_require_server();
    SELECT * INTO v_c FROM public.line_contacts c WHERE c.line_user_id = p_line_user_id;
    IF v_c.id IS NULL OR public._line_user_blocked(p_line_user_id, 'GENERAL') THEN
        RETURN jsonb_build_object('role', 'NONE');
    END IF;
    v_kind := public._line_rich_menu_kind(v_c);
    IF v_kind = 'CUSTOMER' THEN
        SELECT cu.name INTO v_name FROM public.customers cu WHERE cu.id = v_c.customer_id;
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', b.id, 'bill_no', b.bill_no, 'balance_due', b.balance_due)
                                  ORDER BY b.created_at DESC), '[]'::jsonb)
          INTO v_bills
          FROM (SELECT b.* FROM public.bills b
                 WHERE b.customer_id = v_c.customer_id AND b.status IN ('CONFIRMED', 'ACTIVE') AND b.balance_due > 0
                 ORDER BY b.created_at DESC LIMIT 10) b;
        SELECT s.bill_id INTO v_waiting FROM public.line_payment_slips s
          JOIN public.bills b ON b.id = s.bill_id AND b.status IN ('CONFIRMED', 'ACTIVE') AND b.balance_due > 0
         WHERE s.contact_id = v_c.id AND s.status = 'PENDING' AND s.image_path IS NULL AND s.created_at > now() - interval '1 day'
         ORDER BY s.created_at DESC LIMIT 1;
        v_paying := EXISTS (SELECT 1 FROM public.line_messages m
                             WHERE m.contact_id = v_c.id AND m.direction = 'IN' AND m.message_type = 'POSTBACK'
                               AND m.text = p_pay_marker AND m.event_at > now() - interval '30 minutes')
                    OR EXISTS (SELECT 1 FROM public.line_payment_slips s
                                WHERE s.contact_id = v_c.id AND s.status = 'PENDING' AND s.image_path IS NULL
                                  AND s.created_at > now() - interval '30 minutes');
    END IF;
    RETURN jsonb_build_object('role', v_kind, 'contact_id', v_c.id, 'customer_name', v_name, 'bills', v_bills,
                              'waiting_bill_id', v_waiting, 'paying', v_paying);
END;
$$;

-- the shop is told once in a while per person (same cooldown as new friends) that a picture came
CREATE OR REPLACE FUNCTION public._line_chat_image_notify(p_c public.line_contacts, p_image_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_owner uuid;
    v_who   text;
BEGIN
    IF NOT public._line_owner_notice_allowed(p_c.id) THEN
        RETURN;
    END IF;
    SELECT p.id INTO v_owner FROM public.profiles p WHERE p.role = 'OWNER' AND p.status = 'ACTIVE' ORDER BY p.created_at LIMIT 1;
    IF v_owner IS NULL THEN
        RETURN;
    END IF;
    SELECT COALESCE(cu.name, NULLIF(p_c.display_name, ''), 'ไม่ทราบชื่อ') INTO v_who
      FROM (SELECT 1) x LEFT JOIN public.customers cu ON cu.id = p_c.customer_id;
    PERFORM public._notify('LINE_IMAGE:' || p_image_id, 'LINE_IMAGE', 'INFO', v_owner, NULL, 'LINE_CONTACT', p_c.id,
                           'ลูกค้าส่งรูปทาง LINE', v_who || CASE WHEN p_c.customer_id IS NULL THEN ' · ยังไม่ได้ผูกเป็นลูกค้า' ELSE '' END);
END;
$$;

-- A picture that came in the chat (already in the bucket under <contact id>/): kept once per LINE message.
-- p_kind UNSORTED = the chat asks what it is; OTHER = kept for the shop (and the shop is told).
CREATE OR REPLACE FUNCTION public.line_chat_image_save(p_line_user_id text, p_line_message_id text, p_path text, p_kind text, p_reading jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c  public.line_contacts%ROWTYPE;
    v_id uuid;
BEGIN
    PERFORM public._line_require_server();
    SELECT * INTO v_c FROM public.line_contacts c WHERE c.line_user_id = p_line_user_id;
    IF v_c.id IS NULL OR public._line_user_blocked(p_line_user_id, 'GENERAL') THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF p_kind NOT IN ('UNSORTED', 'OTHER') OR p_line_message_id IS NULL OR p_line_message_id !~ '^[0-9]{1,30}$'
       OR p_path IS NULL OR p_path !~ ('^' || v_c.id::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$')
       OR (p_reading IS NOT NULL AND (jsonb_typeof(p_reading) <> 'object' OR length(p_reading::text) > 2000)) THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    SELECT i.id INTO v_id FROM public.line_chat_images i WHERE i.line_message_id = p_line_message_id;
    IF v_id IS NOT NULL THEN
        RETURN jsonb_build_object('result', 'OK', 'id', v_id, 'duplicate', true);
    END IF;
    INSERT INTO public.line_chat_images (contact_id, line_message_id, image_path, kind, reading)
    VALUES (v_c.id, p_line_message_id, p_path, p_kind, p_reading)
    RETURNING id INTO v_id;
    IF p_kind = 'OTHER' AND public._line_rich_menu_kind(v_c) IN ('CUSTOMER', 'GENERAL') THEN
        PERFORM public._line_chat_image_notify(v_c, v_id);
    END IF;
    RETURN jsonb_build_object('result', 'OK', 'id', v_id, 'duplicate', false);
END;
$$;

-- What a waiting picture is, from the chat buttons (or the AI reading): SLIP of one of the customer's bills (to สลิปรอตรวจ;
-- p_amount NULL = what is owed), or OTHER (kept for the shop). Only the person who sent it, within 7 days, once.
CREATE OR REPLACE FUNCTION public.line_chat_image_sort(p_line_user_id text, p_image_id uuid, p_as text, p_bill_id uuid,
                                                       p_amount numeric, p_owner_messages jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c      public.line_contacts%ROWTYPE;
    v_i      public.line_chat_images%ROWTYPE;
    v_kind   text;
    v_due    numeric;
    v_r      jsonb;
BEGIN
    PERFORM public._line_require_server();
    SELECT * INTO v_c FROM public.line_contacts c WHERE c.line_user_id = p_line_user_id;
    IF v_c.id IS NULL OR public._line_user_blocked(p_line_user_id, 'GENERAL') THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    SELECT * INTO v_i FROM public.line_chat_images i
     WHERE i.id = p_image_id AND i.contact_id = v_c.id AND i.created_at > now() - interval '7 days'
       FOR UPDATE;
    IF v_i.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF v_i.kind <> 'UNSORTED' THEN
        RETURN jsonb_build_object('result', 'ALREADY', 'kind', v_i.kind);
    END IF;
    v_kind := public._line_rich_menu_kind(v_c);
    IF p_as = 'OTHER' THEN
        UPDATE public.line_chat_images SET kind = 'OTHER' WHERE id = v_i.id;
        IF v_kind IN ('CUSTOMER', 'GENERAL') THEN
            PERFORM public._line_chat_image_notify(v_c, v_i.id);
        END IF;
        RETURN jsonb_build_object('result', 'OK', 'kind', 'OTHER');
    END IF;
    IF p_as <> 'SLIP' OR p_bill_id IS NULL THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    IF v_kind <> 'CUSTOMER' OR public._line_pay_contact(p_line_user_id, p_bill_id) IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    SELECT b.balance_due INTO v_due FROM public.bills b WHERE b.id = p_bill_id;
    v_r := public._line_slip_record(v_c, p_bill_id,
                                    CASE WHEN p_amount IS NULL OR p_amount <= 0 OR p_amount > v_due THEN v_due ELSE round(p_amount, 2) END,
                                    v_i.image_path, v_c.id, p_owner_messages);
    IF v_r ->> 'result' = 'OK' THEN
        UPDATE public.line_chat_images SET kind = 'SLIP', slip_id = (v_r ->> 'slip_id')::uuid WHERE id = v_i.id;
    END IF;
    RETURN v_r;
END;
$$;

-- The owner's picture as an income / expense entry (same checks and ledger as the LINE finance form).
CREATE OR REPLACE FUNCTION public.line_chat_image_finance(p_line_user_id text, p_image_id uuid, p_kind text, p_category text,
                                                          p_amount numeric, p_channel text, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_i public.line_chat_images%ROWTYPE;
    v_r jsonb;
BEGIN
    PERFORM public._line_require_server();
    IF public._line_owner_id(p_line_user_id) IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_OWNER');
    END IF;
    SELECT i.* INTO v_i FROM public.line_chat_images i
      JOIN public.line_contacts c ON c.id = i.contact_id AND c.line_user_id = p_line_user_id
     WHERE i.id = p_image_id AND i.created_at > now() - interval '7 days'
       FOR UPDATE OF i;
    IF v_i.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_FOUND');
    END IF;
    IF v_i.kind NOT IN ('UNSORTED', 'OTHER') THEN
        RETURN jsonb_build_object('result', 'ALREADY', 'kind', v_i.kind, 'doc_no', v_i.finance_doc);
    END IF;
    -- no note typed: what the reading said the bill was for
    v_r := public.line_finance_entry(p_line_user_id, p_kind, p_category, p_amount, p_channel,
                                     COALESCE(NULLIF(btrim(COALESCE(p_note, '')), ''), left(v_i.reading ->> 'title', 500)));
    IF v_r ->> 'result' = 'OK' THEN
        UPDATE public.line_chat_images SET kind = 'FINANCE', finance_doc = v_r ->> 'doc_no' WHERE id = v_i.id;
    END IF;
    RETURN v_r;
END;
$$;

-- The shop's page of one LINE person: the pictures they sent (newest first). OWNER, or members with the bills menu
-- (they may open the pictures: the bucket's read rule).
CREATE OR REPLACE FUNCTION public.line_chat_images_list(p_contact_id uuid)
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
        SELECT jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'image_path', i.image_path,
                                            'finance_doc', i.finance_doc, 'created_at', i.created_at) ORDER BY i.created_at DESC)
          FROM (SELECT * FROM public.line_chat_images WHERE contact_id = p_contact_id ORDER BY created_at DESC LIMIT 30) i), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public._line_slip_record(public.line_contacts, uuid, numeric, text, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._line_chat_image_notify(public.line_contacts, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._line_staff_alert_types(), public._line_owner_alert_types() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.line_slip_submit(text, uuid, numeric, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_slip_submit(text, uuid, numeric, text, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.line_chat_image_who(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_chat_image_who(text, text) TO service_role;
REVOKE ALL ON FUNCTION public.line_chat_image_save(text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_chat_image_save(text, text, text, text, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.line_chat_image_sort(text, uuid, text, uuid, numeric, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_chat_image_sort(text, uuid, text, uuid, numeric, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.line_chat_image_finance(text, uuid, text, text, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_chat_image_finance(text, uuid, text, text, numeric, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.line_chat_images_list(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.line_chat_images_list(uuid) TO authenticated;

COMMIT;
