-- Bank alerts (owner 2026-12-03): the shop's Android phone (LINE logged in as a second device of the owner's LINE,
-- where GSB NOW sends "เงินเข้า") forwards each alert to /api/bank-alert (MacroDroid, Bearer BANK_ALERT_SECRET).
-- The server reads the amount; the database keeps the alert 90 days. A pending slip whose amount came in to the bank
-- around the same time shows "เงินเข้าแล้ว" in สลิปรอตรวจ; a person still approves the slip (nothing is approved here).

CREATE TABLE IF NOT EXISTS public.bank_alerts (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title        text NOT NULL DEFAULT '' CHECK (char_length(title) <= 200),
    body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
    amount       numeric(14, 2) CHECK (amount IS NULL OR (amount > 0 AND amount < 100000000)),
    direction    text NOT NULL DEFAULT 'UNKNOWN' CHECK (direction IN ('IN', 'OUT', 'UNKNOWN')),
    received_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_alerts_in_amount_idx ON public.bank_alerts (amount, received_at) WHERE direction = 'IN';
CREATE INDEX IF NOT EXISTS bank_alerts_received_idx ON public.bank_alerts (received_at DESC);
ALTER TABLE public.bank_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bank_alerts FROM PUBLIC, anon, authenticated;

-- One alert from the phone. The same words again within 2 minutes is the phone sending twice (a notification shown
-- again), not a second transfer. Alerts older than 90 days are removed here.
CREATE OR REPLACE FUNCTION public.bank_alert_save(p_title text, p_body text, p_amount numeric, p_direction text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_title text := left(btrim(COALESCE(p_title, '')), 200);
    v_body  text := left(btrim(COALESCE(p_body, '')), 2000);
    v_dir   text := CASE WHEN p_direction IN ('IN', 'OUT') THEN p_direction ELSE 'UNKNOWN' END;
    v_amt   numeric := CASE WHEN p_amount > 0 AND p_amount < 100000000 THEN round(p_amount, 2) END;
    v_id    uuid;
BEGIN
    IF v_body = '' THEN
        RETURN jsonb_build_object('result', 'INVALID_INPUT');
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('bank_alert_save'));
    SELECT a.id INTO v_id FROM public.bank_alerts a
     WHERE a.title = v_title AND a.body = v_body AND a.received_at > now() - interval '2 minutes'
     LIMIT 1;
    IF v_id IS NOT NULL THEN
        RETURN jsonb_build_object('result', 'DUPLICATE', 'id', v_id);
    END IF;
    DELETE FROM public.bank_alerts WHERE received_at < now() - interval '90 days';
    INSERT INTO public.bank_alerts (title, body, amount, direction)
    VALUES (v_title, v_body, v_amt, v_dir)
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('result', 'OK', 'id', v_id, 'amount', v_amt, 'direction', v_dir);
END;
$$;
REVOKE ALL ON FUNCTION public.bank_alert_save(text, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bank_alert_save(text, text, numeric, text) TO service_role;

-- สลิปรอตรวจ: as 20261202100000, plus for a pending slip the bank alerts of the same amount within 3 hours of it
-- ('bank_in': how many, the latest time; 'same_amount': other pending slips of that amount) and the time of the
-- latest alert from the phone ('bank_last_at': is the phone still sending).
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
        'bank_last_at', (SELECT max(a.received_at) FROM public.bank_alerts a),
        'rows', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', x.id, 'bill_id', x.bill_id, 'bill_no', b.bill_no, 'balance_due', b.balance_due, 'bill_status', b.status,
                       'customer_name', cu.name, 'line_name', lc.display_name, 'amount', x.amount, 'status', x.status,
                       'approved_amount', x.approved_amount, 'reject_reason', x.reject_reason, 'image_path', x.image_path,
                       'created_at', x.created_at, 'decided_at', x.decided_at,
                       'decided_by', COALESCE(NULLIF(pr.display_name, ''), pr.username),
                       'bank_in', CASE WHEN x.status = 'PENDING' AND x.amount > 0 THEN (
                           SELECT CASE WHEN count(*) > 0 THEN jsonb_build_object(
                                      'count', count(*), 'at', max(a.received_at),
                                      'same_amount', (SELECT count(*) FROM public.line_payment_slips o
                                                       WHERE o.status = 'PENDING' AND o.id <> x.id AND o.amount = x.amount
                                                         AND o.created_at BETWEEN x.created_at - interval '3 hours' AND x.created_at + interval '3 hours')) END
                             FROM public.bank_alerts a
                            WHERE a.direction = 'IN' AND a.amount = x.amount
                              AND a.received_at BETWEEN x.created_at - interval '3 hours' AND x.created_at + interval '3 hours') END
                   ) ORDER BY x.created_at DESC)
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
