-- กราฟรายได้ หน้าจัดการบิล (owner 2026-12-08): replaces the four count cards with a line chart, one line per product.
--   รายได้ = the finance ledger's revenue lines (as รายได้ตามประเภท in the reports): bill confirmed / charge confirmed /
--   other income, VAT excluded, no deposit; a reversal counts against the day it was recorded.
--   Summed on the server per day / week (Monday) / month / year in shop time (Asia/Bangkok), per product (the bill
--   line's product); lines without a product (delivery fee, other income ...) come back with no product.
--   Owner only (owner chose 4ก). Read only. Run after 20261203212728. No existing row is changed.
BEGIN;

CREATE OR REPLACE FUNCTION public.bills_revenue_chart(p_unit text, p_from date, p_to date)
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
        SELECT jsonb_agg(jsonb_build_object('b', t.bucket, 'p', t.product_id, 'n', t.product_name, 'a', t.amount) ORDER BY t.bucket)
          FROM (
            SELECT to_char(date_trunc(p_unit, f.occurred_at AT TIME ZONE 'Asia/Bangkok'), 'YYYY-MM-DD') AS bucket,
                   bl.product_id,
                   MAX(COALESCE(p.name, bl.product_name)) AS product_name,
                   ROUND(SUM(CASE WHEN f.direction < 0 THEN -f.amount ELSE f.amount END), 2) AS amount
              FROM public.finance_ledger_entries f
              LEFT JOIN public.bill_lines bl ON bl.id = f.bill_line_id
              LEFT JOIN public.products p ON p.id = bl.product_id
             WHERE f.entry_type IN ('REVENUE', 'REVERSAL')
               AND f.revenue_class IS NOT NULL
               AND f.occurred_at >= v_from
               AND f.occurred_at < v_to
             GROUP BY 1, 2
            HAVING ROUND(SUM(CASE WHEN f.direction < 0 THEN -f.amount ELSE f.amount END), 2) <> 0
          ) t), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.bills_revenue_chart(text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bills_revenue_chart(text, date, date) TO authenticated;

COMMIT;
