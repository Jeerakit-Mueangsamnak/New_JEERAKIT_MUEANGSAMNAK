-- ตั้งค่า LINE › รายการสินค้า (owner 2026-12-02):
--   - a price switch per product (products.line_show_price) instead of the one switch for the whole list
--     (policies.line.catalog.showPrice is removed; a shop that had it on keeps the prices of the products it shows)
--   - the page is saved with one บันทึก: line_catalog_save writes every category (shown, order) and product (shown, price)
--     in one step (replaces line_catalog_set, one tick at a time)
-- Run after 20261202140000. Rows change only for a shop that had showPrice on (their shown products get the price switch on).
BEGIN;

ALTER TABLE public.products ADD COLUMN IF NOT EXISTS line_show_price boolean NOT NULL DEFAULT false;

UPDATE public.products SET line_show_price = true
 WHERE line_listed
   AND COALESCE((SELECT (s.policies #>> '{line,catalog,showPrice}')::boolean FROM public.store_settings s WHERE s.singleton), false);

-- the customer's list in LINE: a price only for a product whose price switch is on
CREATE OR REPLACE FUNCTION public.line_catalog_items(p_category uuid, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_cat   public.product_categories%ROWTYPE;
    v_off   integer := greatest(COALESCE(p_offset, 0), 0);
BEGIN
    PERFORM public._line_require_server();
    SELECT * INTO v_cat FROM public.product_categories WHERE id = p_category AND line_listed AND active;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    RETURN jsonb_build_object(
        'category', jsonb_build_object('id', v_cat.id, 'name', v_cat.name),
        'show_price', EXISTS (SELECT 1 FROM public.products p WHERE p.category_id = v_cat.id AND p.line_listed AND p.active AND p.line_show_price),
        'total', (SELECT count(*) FROM public.products p WHERE p.category_id = v_cat.id AND p.line_listed AND p.active),
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                       'id', x.id, 'name', x.name, 'unit', x.unit,
                       'rental_price', CASE WHEN x.line_show_price AND x.can_rent THEN x.rental_price END,
                       'sale_price',   CASE WHEN x.line_show_price AND x.can_sell THEN x.sale_price END,
                       'per',          CASE WHEN x.line_show_price AND x.can_rent THEN x.calculation_type END)) ORDER BY x.name)
              FROM (SELECT p.id, p.name, u.name AS unit, p.can_rent, p.can_sell, p.rental_price, p.sale_price, p.calculation_type, p.line_show_price
                      FROM public.products p LEFT JOIN public.units u ON u.id = p.unit_id
                     WHERE p.category_id = v_cat.id AND p.line_listed AND p.active
                     ORDER BY p.name LIMIT 10 OFFSET v_off) x), '[]'::jsonb));
END;
$$;

-- the owner's page: every category with its products, with both switches
CREATE OR REPLACE FUNCTION public.line_catalog_admin()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public._require_owner();
    RETURN jsonb_build_object(
        'categories', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', c.id, 'name', c.name, 'active', c.active, 'line_listed', c.line_listed, 'line_order', c.line_order,
                       'products', COALESCE((
                           SELECT jsonb_agg(jsonb_build_object(
                                      'id', p.id, 'name', p.name, 'active', p.active, 'line_listed', p.line_listed,
                                      'line_show_price', p.line_show_price,
                                      'can_sell', p.can_sell, 'can_rent', p.can_rent, 'sale_price', p.sale_price, 'rental_price', p.rental_price,
                                      'unit', u.name) ORDER BY p.name)
                             FROM public.products p LEFT JOIN public.units u ON u.id = p.unit_id
                            WHERE p.category_id = c.id), '[]'::jsonb)) ORDER BY c.line_order, lower(c.name))
              FROM public.product_categories c), '[]'::jsonb));
END;
$$;

-- one บันทึก for the page. p_categories: [{ id, listed, order }], p_products: [{ id, listed, show_price }] (only what changed)
CREATE OR REPLACE FUNCTION public.line_catalog_save(p_categories jsonb, p_products jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_c   jsonb;
    v_p   jsonb;
    v_nc  integer := 0;
    v_np  integer := 0;
    v_n   integer;
BEGIN
    PERFORM public._require_owner();
    IF jsonb_typeof(COALESCE(p_categories, '[]'::jsonb)) <> 'array' OR jsonb_typeof(COALESCE(p_products, '[]'::jsonb)) <> 'array'
       OR jsonb_array_length(COALESCE(p_categories, '[]'::jsonb)) > 500 OR jsonb_array_length(COALESCE(p_products, '[]'::jsonb)) > 5000 THEN
        RAISE EXCEPTION 'LINE_CATALOG_INVALID' USING ERRCODE = '22023';
    END IF;
    FOR v_c IN SELECT * FROM jsonb_array_elements(COALESCE(p_categories, '[]'::jsonb)) LOOP
        IF jsonb_typeof(v_c -> 'listed') <> 'boolean' OR jsonb_typeof(v_c -> 'order') <> 'number'
           OR (v_c ->> 'order')::numeric NOT BETWEEN 0 AND 9999 OR (v_c ->> 'order')::numeric <> trunc((v_c ->> 'order')::numeric)
           OR COALESCE(v_c ->> 'id', '') !~* '^[0-9a-f-]{36}$' THEN
            RAISE EXCEPTION 'LINE_CATALOG_INVALID' USING ERRCODE = '22023';
        END IF;
        UPDATE public.product_categories
           SET line_listed = (v_c ->> 'listed')::boolean, line_order = (v_c ->> 'order')::integer, updated_at = now()
         WHERE id = (v_c ->> 'id')::uuid;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        IF v_n = 0 THEN
            RAISE EXCEPTION 'LINE_CATALOG_NOT_FOUND' USING ERRCODE = 'P0002';
        END IF;
        v_nc := v_nc + 1;
    END LOOP;
    FOR v_p IN SELECT * FROM jsonb_array_elements(COALESCE(p_products, '[]'::jsonb)) LOOP
        IF jsonb_typeof(v_p -> 'listed') <> 'boolean' OR jsonb_typeof(v_p -> 'show_price') <> 'boolean'
           OR COALESCE(v_p ->> 'id', '') !~* '^[0-9a-f-]{36}$' THEN
            RAISE EXCEPTION 'LINE_CATALOG_INVALID' USING ERRCODE = '22023';
        END IF;
        -- a product with no category has nowhere to be shown
        UPDATE public.products
           SET line_listed = (v_p ->> 'listed')::boolean, line_show_price = (v_p ->> 'show_price')::boolean
         WHERE id = (v_p ->> 'id')::uuid AND category_id IS NOT NULL;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        IF v_n = 0 THEN
            RAISE EXCEPTION 'LINE_CATALOG_NOT_FOUND' USING ERRCODE = 'P0002';
        END IF;
        v_np := v_np + 1;
    END LOOP;
    PERFORM public._audit_line(auth.uid(), 'LINE_CATALOG_SAVE', 'LINE_CATALOG', NULL,
                               jsonb_build_object('categories', v_nc, 'products', v_np));
    RETURN jsonb_build_object('categories', v_nc, 'products', v_np);
END;
$$;
REVOKE ALL ON FUNCTION public.line_catalog_save(jsonb, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.line_catalog_save(jsonb, jsonb) TO authenticated;

DROP FUNCTION IF EXISTS public.line_catalog_set(text, uuid, boolean, integer);

-- policies.line without catalog (as 20261202120000 otherwise)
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

UPDATE public.store_settings SET policies = policies #- '{line,catalog}'
 WHERE singleton AND policies #> '{line,catalog}' IS NOT NULL;

COMMIT;
