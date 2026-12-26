-- ส่งบิลเป็นรูปภาพทาง LINE (owner 2026-12-09, ข้อ 2 แบบ ข)
-- 1. The bills screen turns the shop's main bill form into pictures (JPEG, one per A4 page), puts them in the private
--    bucket line-bill-images (bills/<bill id>/<uuid>-<page>.jpg) and sends them with a card carrying the bill's own
--    ชำระเงิน / แนบสลิป buttons (only while money is owed). The database checks every picture link points at those
--    files and every button at that bill's pay form.
-- 2. The latest pictures of each bill are remembered (line_bill_images): the customer's ดูบิล card gets "ดูรูปบิล",
--    which answers with those pictures and the time the shop sent them (the card keeps the current amounts).
-- 3. _line_messages_valid also accepts LINE image messages (https links only).
BEGIN;

-- ----------------------------------------------------------------------------------------------------------------
-- 1. Bucket: written and read by members with the bills menu; LINE reads through long signed links made by the server
-- ----------------------------------------------------------------------------------------------------------------
DO $storage$
BEGIN
    IF to_regclass('storage.buckets') IS NULL THEN
        RETURN;
    END IF;
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES ('line-bill-images', 'line-bill-images', false, 5242880, ARRAY['image/jpeg'])
    ON CONFLICT (id) DO NOTHING;
    DROP POLICY IF EXISTS line_bill_images_insert ON storage.objects;
    CREATE POLICY line_bill_images_insert ON storage.objects FOR INSERT TO authenticated
        WITH CHECK (bucket_id = 'line-bill-images' AND public.has_menu('bills')
                    AND name ~ '^bills/[0-9a-f-]{36}/[0-9a-f-]{36}-[1-4]\.jpg$');
    DROP POLICY IF EXISTS line_bill_images_read ON storage.objects;
    CREATE POLICY line_bill_images_read ON storage.objects FOR SELECT TO authenticated
        USING (bucket_id = 'line-bill-images' AND public.has_menu('bills'));
END;
$storage$;

-- ----------------------------------------------------------------------------------------------------------------
-- 2. The latest pictures sent of each bill
-- ----------------------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.line_bill_images (
    bill_id  uuid PRIMARY KEY REFERENCES public.bills(id) ON DELETE CASCADE,
    paths    text[] NOT NULL CHECK (cardinality(paths) BETWEEN 1 AND 4),
    sent_at  timestamptz NOT NULL DEFAULT now(),
    sent_by  uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);
ALTER TABLE public.line_bill_images ENABLE ROW LEVEL SECURITY;
-- read and written through the functions below only
REVOKE ALL ON public.line_bill_images FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------------------------------------------
-- 3. Messages: as 20261022090000, plus LINE image messages
-- ----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._line_messages_valid(p_messages jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
    v_m jsonb;
BEGIN
    IF p_messages IS NULL OR jsonb_typeof(p_messages) <> 'array'
       OR jsonb_array_length(p_messages) NOT BETWEEN 1 AND 5 THEN
        RETURN false;
    END IF;
    FOR v_m IN SELECT * FROM jsonb_array_elements(p_messages) LOOP
        IF v_m ->> 'type' = 'text' THEN
            IF jsonb_typeof(v_m -> 'text') IS DISTINCT FROM 'string' OR btrim(v_m ->> 'text') = '' OR length(v_m ->> 'text') > 5000 THEN
                RETURN false;
            END IF;
        ELSIF v_m ->> 'type' = 'image' THEN
            IF jsonb_typeof(v_m -> 'originalContentUrl') IS DISTINCT FROM 'string'
               OR jsonb_typeof(v_m -> 'previewImageUrl') IS DISTINCT FROM 'string'
               OR v_m ->> 'originalContentUrl' !~ '^https://' OR length(v_m ->> 'originalContentUrl') > 2000
               OR v_m ->> 'previewImageUrl' !~ '^https://' OR length(v_m ->> 'previewImageUrl') > 2000 THEN
                RETURN false;
            END IF;
        ELSIF v_m ->> 'type' = 'template' THEN
            IF jsonb_typeof(v_m -> 'altText') IS DISTINCT FROM 'string' OR length(v_m ->> 'altText') NOT BETWEEN 1 AND 400
               OR (v_m -> 'template' ->> 'type') IS DISTINCT FROM 'buttons'
               OR jsonb_typeof(v_m -> 'template' -> 'actions') IS DISTINCT FROM 'array'
               OR jsonb_array_length(v_m -> 'template' -> 'actions') NOT BETWEEN 1 AND 4 THEN
                RETURN false;
            END IF;
            IF EXISTS (
                SELECT 1 FROM jsonb_array_elements(v_m -> 'template' -> 'actions') a
                 WHERE jsonb_typeof(a -> 'label') IS DISTINCT FROM 'string'
                    OR length(a ->> 'label') NOT BETWEEN 1 AND 20
                    OR NOT ((a ->> 'type' = 'postback' AND jsonb_typeof(a -> 'data') = 'string'
                             AND length(a ->> 'data') BETWEEN 1 AND 300)
                         OR (a ->> 'type' = 'uri' AND jsonb_typeof(a -> 'uri') = 'string'
                             AND a ->> 'uri' ~ '^https://' AND length(a ->> 'uri') <= 1000))) THEN
                RETURN false;
            END IF;
        ELSIF v_m ->> 'type' = 'flex' THEN
            IF jsonb_typeof(v_m -> 'altText') IS DISTINCT FROM 'string' OR length(v_m ->> 'altText') NOT BETWEEN 1 AND 400
               OR jsonb_typeof(v_m -> 'contents') IS DISTINCT FROM 'object'
               OR (v_m -> 'contents' ->> 'type') NOT IN ('bubble', 'carousel')
               OR octet_length((v_m -> 'contents')::text) > 30000 THEN
                RETURN false;
            END IF;
            IF EXISTS (
                SELECT 1 FROM jsonb_path_query(v_m -> 'contents', 'strict $.**.action') a
                 WHERE jsonb_typeof(a) = 'object'
                   AND NOT ((a ->> 'type' = 'postback' AND jsonb_typeof(a -> 'data') = 'string'
                             AND length(a ->> 'data') BETWEEN 1 AND 300)
                         OR (a ->> 'type' = 'uri' AND jsonb_typeof(a -> 'uri') = 'string'
                             AND a ->> 'uri' ~ '^(https://|tel:)' AND length(a ->> 'uri') <= 1000))) THEN
                RETURN false;
            END IF;
        ELSE
            RETURN false;
        END IF;
    END LOOP;
    RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------------------------------------------
-- 4. Send the bill as pictures: as line_bill_send_card (20261125100000), with picture messages of this bill's own
--    files first and at most one card with the two pay-form buttons of this bill
-- ----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_bill_send_image(p_bill_id uuid, p_paths text[], p_messages jsonb, p_idempotency_key text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_customer uuid;
    v_c        public.line_contacts%ROWTYPE;
    v_key      text;
    v_id       uuid;
    v_status   text;
    v_new      boolean := false;
    v_pay      text := '^https://liff\.line\.me/[A-Za-z0-9-]{1,60}/pay\?bill=' || p_bill_id::text || '(&tab=slip)?$';
    v_file     text := '^bills/' || p_bill_id::text || '/[0-9a-f-]{36}-[1-4]\.jpg$';
    v_images   jsonb;
    v_path     text;
    v_i        integer := 0;
BEGIN
    PERFORM public._require_active_member();
    PERFORM public._require_menu('bills', 'line');
    IF p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 8 AND 120 THEN
        RAISE EXCEPTION 'IDEMPOTENCY_KEY_REQUIRED' USING ERRCODE = '22023';
    END IF;
    IF p_paths IS NULL OR cardinality(p_paths) NOT BETWEEN 1 AND 4
       OR EXISTS (SELECT 1 FROM unnest(p_paths) p WHERE p IS NULL OR p !~ v_file)
       OR (SELECT count(DISTINCT p) FROM unnest(p_paths) p) <> cardinality(p_paths) THEN
        RAISE EXCEPTION 'LINE_MESSAGE_INVALID' USING ERRCODE = '22023';
    END IF;
    IF to_regclass('storage.objects') IS NOT NULL
       AND (SELECT count(*) FROM storage.objects o WHERE o.bucket_id = 'line-bill-images' AND o.name = ANY (p_paths)) <> cardinality(p_paths) THEN
        RAISE EXCEPTION 'LINE_MESSAGE_INVALID' USING ERRCODE = '22023';
    END IF;

    -- pictures first, in page order, each pointing at its own file; then at most one card
    v_images := COALESCE((SELECT jsonb_agg(m ORDER BY o) FROM jsonb_array_elements(p_messages) WITH ORDINALITY AS t(m, o) WHERE m ->> 'type' = 'image'), '[]'::jsonb);
    IF NOT public._line_messages_valid(p_messages)
       OR jsonb_array_length(v_images) <> cardinality(p_paths)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_messages) WITH ORDINALITY AS t(m, o)
                   WHERE m ->> 'type' NOT IN ('image', 'flex')
                      OR (m ->> 'type' = 'image' AND o > cardinality(p_paths))
                      OR (m ->> 'type' = 'flex' AND o <> cardinality(p_paths) + 1))
       OR (SELECT count(*) FROM jsonb_path_query(p_messages, 'strict $.**.action') a) > 2
       OR EXISTS (SELECT 1 FROM jsonb_path_query(p_messages, 'strict $.**.action') a
                   WHERE a ->> 'type' IS DISTINCT FROM 'uri' OR COALESCE(a ->> 'uri', '') !~ v_pay) THEN
        RAISE EXCEPTION 'LINE_MESSAGE_INVALID' USING ERRCODE = '22023';
    END IF;
    FOREACH v_path IN ARRAY p_paths LOOP
        v_i := v_i + 1;
        IF (v_images -> (v_i - 1) ->> 'originalContentUrl') !~ ('^https://[^/]+/storage/v1/object/sign/line-bill-images/' || v_path || '\?token=[A-Za-z0-9._-]+$')
           OR (v_images -> (v_i - 1) ->> 'previewImageUrl') IS DISTINCT FROM (v_images -> (v_i - 1) ->> 'originalContentUrl') THEN
            RAISE EXCEPTION 'LINE_MESSAGE_INVALID' USING ERRCODE = '22023';
        END IF;
    END LOOP;

    SELECT b.customer_id INTO v_customer FROM public.bills b WHERE b.id = p_bill_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'BILL_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO v_c FROM public.line_contacts c WHERE c.customer_id = v_customer AND c.status = 'LINKED';
    IF v_customer IS NULL OR v_c.id IS NULL THEN
        RAISE EXCEPTION 'LINE_CONTACT_NOT_LINKED' USING ERRCODE = '22023';
    END IF;
    IF v_c.needs_review THEN
        RAISE EXCEPTION 'LINE_CONTACT_NEEDS_REVIEW' USING ERRCODE = '22023';
    END IF;
    IF NOT v_c.followed THEN
        RAISE EXCEPTION 'LINE_CONTACT_UNREACHABLE' USING ERRCODE = '22023';
    END IF;

    v_key := 'U:' || auth.uid() || ':' || p_idempotency_key;
    INSERT INTO public.line_deliveries (contact_id, source_type, source_id, template_key, messages, dedupe_key, requested_by)
    VALUES (v_c.id, 'BILL', p_bill_id, 'BILL_IMAGE', p_messages, v_key, auth.uid())
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING id, status INTO v_id, v_status;
    IF v_id IS NULL THEN
        SELECT id, status INTO v_id, v_status FROM public.line_deliveries WHERE dedupe_key = v_key;
    ELSE
        v_new := true;
        INSERT INTO public.line_bill_images (bill_id, paths, sent_at, sent_by)
        VALUES (p_bill_id, p_paths, now(), auth.uid())
        ON CONFLICT (bill_id) DO UPDATE SET paths = EXCLUDED.paths, sent_at = EXCLUDED.sent_at, sent_by = EXCLUDED.sent_by;
        PERFORM public._audit('LINE_SEND', 'BILL', p_bill_id, NULL,
                              jsonb_build_object('delivery_id', v_id, 'contact_id', v_c.id, 'template', 'BILL_IMAGE', 'pages', cardinality(p_paths)),
                              NULL, NULL, false, NULL, NULL, 'LINE');
    END IF;
    RETURN jsonb_build_object('delivery_id', v_id, 'status', v_status, 'duplicate', NOT v_new);
END;
$$;
REVOKE ALL ON FUNCTION public.line_bill_send_image(uuid, text[], jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.line_bill_send_image(uuid, text[], jsonb, text) TO authenticated;

-- ----------------------------------------------------------------------------------------------------------------
-- 5. Customer ดูบิล: as 20261126100000, plus when the shop last sent the bill's pictures (image_at)
-- ----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_menu_customer_bills(p_line_user_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v public.line_contacts%ROWTYPE;
BEGIN
    PERFORM public._line_require_server();
    v := public._line_menu_contact(p_line_user_id, ARRAY['CUSTOMER']);
    IF v.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_ALLOWED');
    END IF;
    RETURN jsonb_build_object(
        'result', 'OK',
        'customer_name', (SELECT cu.name FROM public.customers cu WHERE cu.id = v.customer_id),
        'owed', (SELECT COALESCE(sum(b.balance_due), 0) FROM public.bills b WHERE b.customer_id = v.customer_id AND b.status IN ('CONFIRMED', 'ACTIVE')),
        'rows', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', x.id, 'bill_no', x.bill_no, 'status', x.status, 'grand_total', x.grand_total,
                       'balance_due', x.balance_due, 'due_date', x.due_date, 'return_at', x.return_at,
                       'image_at', x.image_at) ORDER BY x.at DESC)
              FROM (SELECT b.id, b.bill_no, b.status, b.grand_total, b.balance_due, b.due_date,
                           COALESCE(b.confirmed_at, b.created_at) AS at,
                           (SELECT min(l.rental_end_at) FROM public.bill_lines l
                             WHERE l.bill_id = b.id AND l.line_mode = 'RENTAL' AND l.obligation_held_here > 0) AS return_at,
                           (SELECT i.sent_at FROM public.line_bill_images i WHERE i.bill_id = b.id) AS image_at
                      FROM public.bills b
                     WHERE b.customer_id = v.customer_id AND b.status IN ('CONFIRMED', 'ACTIVE')
                     ORDER BY COALESCE(b.confirmed_at, b.created_at) DESC
                     LIMIT 10) x), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION public.line_menu_customer_bills(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_menu_customer_bills(text) TO service_role;

-- ----------------------------------------------------------------------------------------------------------------
-- 6. "ดูรูปบิล": the latest pictures of one bill, only to that bill's own linked customer (open or closed bill)
-- ----------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.line_menu_bill_images(p_line_user_id text, p_bill_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v   public.line_contacts%ROWTYPE;
    v_i public.line_bill_images%ROWTYPE;
BEGIN
    PERFORM public._line_require_server();
    v := public._line_pay_contact(p_line_user_id, p_bill_id);
    IF v.id IS NULL THEN
        RETURN jsonb_build_object('result', 'NOT_ALLOWED');
    END IF;
    SELECT * INTO v_i FROM public.line_bill_images i WHERE i.bill_id = p_bill_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'NO_IMAGE');
    END IF;
    RETURN jsonb_build_object('result', 'OK', 'bill_no', (SELECT b.bill_no FROM public.bills b WHERE b.id = p_bill_id),
                              'paths', to_jsonb(v_i.paths), 'sent_at', v_i.sent_at);
END;
$$;
REVOKE ALL ON FUNCTION public.line_menu_bill_images(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.line_menu_bill_images(text, uuid) TO service_role;

COMMIT;
