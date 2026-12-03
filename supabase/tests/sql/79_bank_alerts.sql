-- Rule tests for supabase/migrations/20261203150000_bank_alerts_v1.sql (owner 2026-12-03): bank alerts forwarded
-- from the shop's phone are kept (server only), and a pending slip of the same amount shows "เงินเข้าแล้ว".
-- Uses the pending slip of 10 from 78 (t.v('ci_sort')).
\set ON_ERROR_STOP 1

SELECT t.err('BANKALERT', 'save is not for a signed-in user', 'owner',
    $q$select public.bank_alert_save('GSB NOW', 'เงินเข้า 10 บาท', 10, 'IN')$q$, 'permission denied');
SELECT t.err('BANKALERT', 'the alerts are not readable by a signed-in user', 'owner',
    $q$select count(*) from public.bank_alerts$q$, 'permission denied');
SELECT t.check('BANKALERT', 'empty words are refused', public.bank_alert_save('GSB NOW', '  ', 10, 'IN') ->> 'result' = 'INVALID_INPUT');

SELECT t.set('ba_none', (t.ok('BANKALERT', 'slip list', 'cashier', $q$select public.line_slips_list('PENDING', 100, 0)$q$))::text);
SELECT t.check('BANKALERT', 'before any alert: the slip has no bank_in',
    EXISTS (SELECT 1 FROM jsonb_array_elements(t.v('ba_none')::jsonb -> 'rows') r
             WHERE r ->> 'id' = t.v('ci_sort')::jsonb ->> 'slip_id' AND r -> 'bank_in' = 'null'::jsonb));

-- money out and another amount do not count
SELECT t.set('ba_out', public.bank_alert_save('GSB NOW', 'เงินออก 10.00 บาท test-out', 10, 'OUT') ->> 'result');
SELECT t.set('ba_other', public.bank_alert_save('GSB NOW', 'เงินเข้า 11.00 บาท test-other', 11, 'IN') ->> 'result');
SELECT t.set('ba_in', public.bank_alert_save('GSB NOW', 'เงินเข้า 10.00 บาท test-in', 10, 'IN')::text);
SELECT t.check('BANKALERT', 'saved: amount and direction kept',
    t.v('ba_out') = 'OK' AND t.v('ba_other') = 'OK' AND t.v('ba_in')::jsonb ->> 'result' = 'OK'
    AND (SELECT amount = 10 AND direction = 'IN' FROM public.bank_alerts WHERE id = (t.v('ba_in')::jsonb ->> 'id')::uuid));
SELECT t.check('BANKALERT', 'the phone sending the same words again within 2 minutes keeps one',
    public.bank_alert_save('GSB NOW', 'เงินเข้า 10.00 บาท test-in', 10, 'IN') ->> 'result' = 'DUPLICATE'
    AND (SELECT count(*) FROM public.bank_alerts WHERE body = 'เงินเข้า 10.00 บาท test-in') = 1);
SELECT t.set('ba_range', public.bank_alert_save('GSB NOW', 'test-range', -5, 'SIDEWAYS')::text);
SELECT t.check('BANKALERT', 'an amount out of range is kept as words only',
    t.v('ba_range')::jsonb ->> 'result' = 'OK' AND (t.v('ba_range')::jsonb ->> 'amount') IS NULL
    AND (SELECT direction FROM public.bank_alerts WHERE body = 'test-range') = 'UNKNOWN');

SELECT t.set('ba_list', (t.ok('BANKALERT', 'slip list', 'cashier', $q$select public.line_slips_list('PENDING', 100, 0)$q$))::text);
SELECT t.check('BANKALERT', 'the pending slip of 10 shows one money-in alert (not the money out, not 11); the latest alert time is given',
    EXISTS (SELECT 1 FROM jsonb_array_elements(t.v('ba_list')::jsonb -> 'rows') r
             WHERE r ->> 'id' = t.v('ci_sort')::jsonb ->> 'slip_id'
               AND (r -> 'bank_in' ->> 'count')::int = 1 AND r -> 'bank_in' ? 'same_amount')
    AND t.v('ba_list')::jsonb ->> 'bank_last_at' IS NOT NULL);
SELECT t.check('BANKALERT', 'a decided slip never shows bank_in',
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements((t.ok('BANKALERT', 'all slips', 'cashier', $q$select public.line_slips_list(NULL, 100, 0)$q$)) -> 'rows') r
                 WHERE r ->> 'status' <> 'PENDING' AND r -> 'bank_in' <> 'null'::jsonb));

DELETE FROM public.bank_alerts WHERE body LIKE '%test-%' OR body = 'test-range';
