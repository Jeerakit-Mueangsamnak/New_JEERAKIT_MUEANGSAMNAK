-- แท็บ ยอดเงิน ของกราฟหน้าจัดการบิล (owner 2026-12-26): the money actually taken each day, not the revenue of the bills
--   issued that day (the กราฟเส้น tab keeps bills_revenue_chart). Owner chose: deposits count (1ก), money given back
--   counts against the day it was given back (2ก), one amount per period (no product split).
--   Money in  = bill payments by their received day (status COMPLETED / REFUNDED, as รายการเงินเข้า-ออก reads them),
--               except a payment taken from the deposit ('หักจากมัดจำ': no new money, the deposit was counted when paid).
--   Money out = refunds paid (refunds.status PAID, by paid_at) and deposits given back (bill_deposit_refund keeps no
--               row of its own: its audit row DEPOSIT_REFUND holds the amount).
--   A voided payment (bill void) and a reversed refund are not money taken / given, as in รายการเงินเข้า-ออก.
--   Summed on the server per day / week (Monday) / month / year in shop time (Asia/Bangkok), the same rows as
--   bills_revenue_chart with no product. Owner only. Read only. Run after 20261208140306. No existing row is changed.
BEGIN;

CREATE OR REPLACE FUNCTION public.bills_payment_chart(p_unit text, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_from timestamptz;
    v_to   timestamptz;
BEGIN
    IF NOT public.is_owner() THEN
        RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    IF p_unit IS NULL OR p_unit NOT IN ('day', 'week', 'month', 'year')
       OR p_from IS NULL OR p_to IS NULL OR p_to <= p_from OR p_to - p_from > 4000 THEN
        RAISE EXCEPTION 'INVALID_RANGE' USING ERRCODE = '22023';
    END IF;
    -- p_from .. p_to (not included) are shop days
    v_from := p_from::timestamp AT TIME ZONE 'Asia/Bangkok';
    v_to   := p_to::timestamp AT TIME ZONE 'Asia/Bangkok';
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('b', t.bucket, 'p', NULL, 'n', NULL, 'a', t.amount) ORDER BY t.bucket)
          FROM (
            SELECT to_char(date_trunc(p_unit, m.at AT TIME ZONE 'Asia/Bangkok'), 'YYYY-MM-DD') AS bucket,
                   ROUND(SUM(m.amount), 2) AS amount
              FROM (
                SELECT p.received_at AS at, p.amount
                  FROM public.payments p
                 WHERE p.status IN ('COMPLETED', 'REFUNDED')
                   AND NOT (p.method = 'OTHER' AND p.reference IS NOT DISTINCT FROM 'หักจากมัดจำ')
                   AND p.received_at >= v_from AND p.received_at < v_to
                UNION ALL
                SELECT r.paid_at, -r.amount
                  FROM public.refunds r
                 WHERE r.status = 'PAID'
                   AND r.paid_at >= v_from AND r.paid_at < v_to
                UNION ALL
                SELECT l.created_at, -l.amount
                  FROM public.audit_logs l
                 WHERE l.action = 'DEPOSIT_REFUND' AND l.entity_type = 'BILL' AND l.result = 'SUCCESS' AND l.amount > 0
                   AND l.created_at >= v_from AND l.created_at < v_to
              ) m
             GROUP BY 1
            HAVING ROUND(SUM(m.amount), 2) <> 0
          ) t), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.bills_payment_chart(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bills_payment_chart(text, date, date) TO authenticated;

COMMIT;
