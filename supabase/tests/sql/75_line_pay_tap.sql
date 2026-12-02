-- Rule tests for supabase/migrations/20261202100000_line_pay_tap_v1.sql (owner 2026-12-02).
-- 1 bill card → 2 the customer opens the pay form = one waiting item + a notice in the app → 3 a slip fills that item
-- (picture shown to the shop) → 4 a member approves (money in, bill follows, LINE answers) or rejects.
-- Runs after 73_line_slips_tasks.sql (t.v('uc') = c1's checked LINE, t.v('ux') = a LINE of nobody, t.v('slip_prod')).
\set ON_ERROR_STOP 1

SELECT t.set('pt_owner_line', t.lf_link('owner', '6'));

-- 1. a bill of c1 that owes 20, and its card with the pay buttons
SELECT t.set('pt_pb', (t.ok('PAYTAP', 'bill owing 20', 'cashier', t.issue('slip_prod', 2, 'key-paytap-bill-1', NULL, false, true))) -> 'bill' ->> 'id');
SELECT t.check('PAYTAP', '... owes 20', (t.bill('pt_pb')).balance_due = 20 AND (t.bill('pt_pb')).paid_amount = 0);

-- 2. the customer opens the pay form
SELECT t.set('pt1', public.line_pay_tap(t.v('uc'), t.v('pt_pb')::uuid)::text);
SELECT t.check('PAYTAP', 'tap: OK, a new waiting item', t.v('pt1')::jsonb ->> 'result' = 'OK' AND (t.v('pt1')::jsonb ->> 'created')::boolean);
SELECT t.set('pt_p1', t.v('pt1')::jsonb ->> 'slip_id');
SELECT t.check('PAYTAP', '... PENDING, no picture, amount = what the bill owes, no money taken',
    (SELECT status = 'PENDING' AND image_path IS NULL AND amount = 20 FROM public.line_payment_slips WHERE id = t.v('pt_p1')::uuid)
    AND (t.bill('pt_pb')).paid_amount = 0);
SELECT t.check('PAYTAP', '... the owner gets a notice in the app',
    EXISTS (SELECT 1 FROM public.notifications WHERE event_key = 'LINE_PAY_TAP:' || t.v('pt_p1') || ':' || t.u('owner')
            AND title LIKE 'ลูกค้ากดชำระเงิน%' AND status = 'UNREAD'));
SELECT t.check('PAYTAP', 'tap again: the same item, nothing new',
    public.line_pay_tap(t.v('uc'), t.v('pt_pb')::uuid) ->> 'slip_id' = t.v('pt_p1')
    AND (SELECT count(*) FROM public.line_payment_slips WHERE bill_id = t.v('pt_pb')::uuid) = 1
    AND (SELECT count(*) FROM public.notifications WHERE event_key LIKE 'LINE_PAY_TAP:%' AND entity_id = t.v('pt_pb')::uuid) = 1);
SELECT t.check('PAYTAP', 'tap from a LINE of nobody: NOT_FOUND', public.line_pay_tap(t.v('ux'), t.v('pt_pb')::uuid) ->> 'result' = 'NOT_FOUND');
SELECT t.err('PAYTAP', 'tap: not for a signed-in user', 'owner',
    format($q$select public.line_pay_tap(%L, %L::uuid)$q$, t.v('uc'), t.v('pt_pb')), 'permission denied');
SELECT t.check('PAYTAP', 'pay form: a tap without a picture is not a "slip sent"',
    jsonb_array_length(public.line_pay_form(t.v('uc'), t.v('pt_pb')::uuid) -> 'slips') = 0);
SELECT t.check('PAYTAP', 'slip list: the item waits, without a picture',
    EXISTS (SELECT 1 FROM jsonb_array_elements((t.ok('PAYTAP', 'list', 'cashier', $q$select public.line_slips_list('PENDING', 100, 0)$q$)) -> 'rows') r
             WHERE r ->> 'id' = t.v('pt_p1') AND r ->> 'image_path' IS NULL));

-- 3. the customer attaches a slip: the same item gets the picture
SELECT t.set('pt_ps', public.line_slip_submit(t.v('uc'), t.v('pt_pb')::uuid, 15, t.v('pt_pb') || '/' || gen_random_uuid() || '.jpg',
    '[{"type":"text","text":"ลูกค้าแนบสลิป"}]'::jsonb)::text);
SELECT t.check('PAYTAP', 'slip: fills the waiting item (same id), picture + amount 15',
    t.v('pt_ps')::jsonb ->> 'slip_id' = t.v('pt_p1')
    AND (SELECT image_path IS NOT NULL AND amount = 15 FROM public.line_payment_slips WHERE id = t.v('pt_p1')::uuid)
    AND (SELECT count(*) FROM public.line_payment_slips WHERE bill_id = t.v('pt_pb')::uuid) = 1);
SELECT t.check('PAYTAP', '... the owner is told: notice in the app + LINE',
    EXISTS (SELECT 1 FROM public.notifications WHERE event_key = 'LINE_SLIP:' || t.v('pt_p1') || ':' || t.u('owner'))
    AND EXISTS (SELECT 1 FROM public.line_deliveries WHERE dedupe_key LIKE 'SLIP:' || t.v('pt_p1') || ':%' AND template_key = 'SLIP_OWNER_NEW'));
SELECT t.check('PAYTAP', '... pay form now shows it as a slip sent, waiting',
    (public.line_pay_form(t.v('uc'), t.v('pt_pb')::uuid) -> 'slips' -> 0 ->> 'status') = 'PENDING');

-- 4. a member approves: money in, the bill follows, LINE answers once
SELECT t.set('pt_pays0', t.pay_count('pt_pb')::text);
SELECT t.ok('PAYTAP', 'approve 15', 'cashier',
    format($q$select public.line_slip_approve(%L::uuid, 15, NULL, '[{"type":"text","text":"รับยอดแล้ว"}]'::jsonb)$q$, t.v('pt_p1')));
SELECT t.check('PAYTAP', '... paid 15, owes 5, one TRANSFER payment',
    (t.bill('pt_pb')).paid_amount = 15 AND (t.bill('pt_pb')).balance_due = 5 AND t.pay_count('pt_pb') = t.v('pt_pays0')::bigint + 1);
SELECT t.check('PAYTAP', '... APPROVED, the customer is told once',
    (SELECT status FROM public.line_payment_slips WHERE id = t.v('pt_p1')::uuid) = 'APPROVED'
    AND (SELECT count(*) FROM public.line_deliveries WHERE dedupe_key = 'SLIP_APPROVED:' || t.v('pt_p1')) = 1);

-- 2 → 4 without a picture: the customer only taps, the member sees the money in the bank and approves
SELECT t.set('pt_p2', public.line_pay_tap(t.v('uc'), t.v('pt_pb')::uuid) ->> 'slip_id');
SELECT t.check('PAYTAP', 'tap after the approve: a new item for what is still owed (5)',
    t.v('pt_p2') <> t.v('pt_p1') AND (SELECT amount = 5 AND image_path IS NULL FROM public.line_payment_slips WHERE id = t.v('pt_p2')::uuid));
SELECT t.ok('PAYTAP', 'approve 5 without a picture', 'cashier',
    format($q$select public.line_slip_approve(%L::uuid, 5, NULL, '[{"type":"text","text":"รับยอดแล้ว"}]'::jsonb)$q$, t.v('pt_p2')));
SELECT t.check('PAYTAP', '... paid 20, owes 0, the customer is told',
    (t.bill('pt_pb')).paid_amount = 20 AND (t.bill('pt_pb')).balance_due = 0
    AND (SELECT count(*) FROM public.line_deliveries WHERE dedupe_key = 'SLIP_APPROVED:' || t.v('pt_p2')) = 1);
SELECT t.check('PAYTAP', 'nothing owed: tap is NOT_PAYABLE, no new item',
    public.line_pay_tap(t.v('uc'), t.v('pt_pb')::uuid) ->> 'result' = 'NOT_PAYABLE'
    AND (SELECT count(*) FROM public.line_payment_slips WHERE bill_id = t.v('pt_pb')::uuid AND status = 'PENDING') = 0);

-- reject a tap that never paid
SELECT t.set('pt_pb2', (t.ok('PAYTAP', 'second bill owing 10', 'cashier', t.issue('slip_prod', 1, 'key-paytap-bill-2', NULL, false, true))) -> 'bill' ->> 'id');
SELECT t.set('pt_p3', public.line_pay_tap(t.v('uc'), t.v('pt_pb2')::uuid) ->> 'slip_id');
SELECT t.ok('PAYTAP', 'reject: the money did not come', 'cashier',
    format($q$select public.line_slip_reject(%L::uuid, 'ยังไม่พบยอดเข้า', '[{"type":"text","text":"ยังไม่พบยอด"}]'::jsonb)$q$, t.v('pt_p3')));
SELECT t.check('PAYTAP', '... REJECTED, no money, the customer sees the reason on the pay form',
    (SELECT status FROM public.line_payment_slips WHERE id = t.v('pt_p3')::uuid) = 'REJECTED' AND (t.bill('pt_pb2')).paid_amount = 0
    AND (public.line_pay_form(t.v('uc'), t.v('pt_pb2')::uuid) -> 'slips' -> 0 ->> 'reject_reason') = 'ยังไม่พบยอดเข้า');

SELECT t.check('PAYTAP', 'grants: tap is server only',
    NOT has_function_privilege('authenticated', 'public.line_pay_tap(text, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.line_pay_tap(text, uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.line_pay_tap(text, uuid)', 'EXECUTE'));

-- put back
SELECT t.lf_unlink('owner');

-- the automatic slip check (EasySlip) is gone
SELECT t.check('PAYTAP', 'slip check removed: no functions, no result columns',
    NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'line_slip_check%')
    AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'line_payment_slips'
                    AND column_name IN ('check_status', 'check_detail', 'check_ref', 'checked_at')));
SELECT t.err_admin('PAYTAP', 'slip check removed: policies.line.slipCheck is refused',
    $q$UPDATE public.store_settings SET policies = jsonb_set(policies, '{line,slipCheck}', '{"enabled": true}') WHERE singleton$q$, 'INVALID_POLICY');
