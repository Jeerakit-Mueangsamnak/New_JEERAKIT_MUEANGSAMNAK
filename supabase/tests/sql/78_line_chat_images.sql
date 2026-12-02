-- Rule tests for supabase/migrations/20261203120000_line_chat_images_v1.sql (owner 2026-12-03): pictures sent in the
-- LINE chat. A customer's slip goes to สลิปรอตรวจ on one of their own bills (a member still approves); the owner's
-- picture becomes an income / expense entry; any other picture is kept for the shop and the shop is told.
-- Uses t.v('uc') (c1's checked LINE, 73), t.issue / 'slip_prod' (72, 73), t.lf_link / t.lf_unlink (63).
\set ON_ERROR_STOP 1

SELECT t.set('ci_contact', (SELECT id::text FROM public.line_contacts WHERE line_user_id = t.v('uc')));
SELECT t.set('ci_bill', (t.ok('CHATIMG', 'a bill of c1 owing 10', 'cashier', t.issue('slip_prod', 1, 'key-chatimg-bill-1', NULL, false, true))) -> 'bill' ->> 'id');
SELECT t.set('ci_path', t.v('ci_contact') || '/' || gen_random_uuid() || '.jpg');

-- who sent it
SELECT t.set('ci_who', public.line_chat_image_who(t.v('uc'), 'kind=menu&a=pay')::text);
SELECT t.check('CHATIMG', 'who: c1 is a customer; the bill owed is listed; not paying yet',
    t.v('ci_who')::jsonb ->> 'role' = 'CUSTOMER' AND t.v('ci_who')::jsonb ->> 'contact_id' = t.v('ci_contact')
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(t.v('ci_who')::jsonb -> 'bills') b WHERE b ->> 'id' = t.v('ci_bill')));
SELECT t.check('CHATIMG', 'who: a LINE nobody added is NONE', public.line_chat_image_who('U' || md5('chatimg-nobody'), 'kind=menu&a=pay') ->> 'role' = 'NONE');
SELECT t.err('CHATIMG', 'who / save / sort / finance are not for a signed-in user', 'owner',
    format($q$select public.line_chat_image_who(%L, 'x')$q$, t.v('uc')), 'permission denied');

-- save: once per LINE message, only under the sender's own folder
SELECT t.check('CHATIMG', 'save: a picture in someone else''s folder is refused',
    public.line_chat_image_save(t.v('uc'), '700001', gen_random_uuid() || '/' || gen_random_uuid() || '.jpg', 'UNSORTED', NULL) ->> 'result' = 'INVALID_INPUT');
SELECT t.check('CHATIMG', 'save: SLIP / FINANCE cannot be set here', public.line_chat_image_save(t.v('uc'), '700001', t.v('ci_path'), 'SLIP', NULL) ->> 'result' = 'INVALID_INPUT');
SELECT t.set('ci_img', public.line_chat_image_save(t.v('uc'), '700001', t.v('ci_path'), 'UNSORTED', '{"type":"SLIP","amount":10}'::jsonb) ->> 'id');
SELECT t.check('CHATIMG', 'save: kept, waiting to be sorted; LINE sending it again keeps one',
    (SELECT kind = 'UNSORTED' AND reading ->> 'type' = 'SLIP' FROM public.line_chat_images WHERE id = t.v('ci_img')::uuid)
    AND (public.line_chat_image_save(t.v('uc'), '700001', t.v('ci_path'), 'UNSORTED', NULL) ->> 'duplicate')::boolean
    AND (SELECT count(*) FROM public.line_chat_images WHERE line_message_id = '700001') = 1);

-- sort as a slip: to สลิปรอตรวจ, nothing paid
SELECT t.check('CHATIMG', 'sort: another LINE cannot use this picture',
    public.line_chat_image_sort(t.v('ux'), t.v('ci_img')::uuid, 'SLIP', t.v('ci_bill')::uuid, NULL, NULL) ->> 'result' = 'NOT_FOUND');
SELECT t.check('CHATIMG', 'sort: a bill that is not c1''s is refused',
    public.line_chat_image_sort(t.v('uc'), t.v('ci_img')::uuid, 'SLIP', gen_random_uuid(), NULL, NULL) ->> 'result' = 'NOT_FOUND');
SELECT t.set('ci_sort', public.line_chat_image_sort(t.v('uc'), t.v('ci_img')::uuid, 'SLIP', t.v('ci_bill')::uuid, 99,
    '[{"type":"text","text":"ลูกค้าแนบสลิป"}]'::jsonb)::text);
SELECT t.check('CHATIMG', 'sort: a waiting slip of that bill with this picture; an amount over what is owed becomes what is owed; no money taken',
    t.v('ci_sort')::jsonb ->> 'result' = 'OK'
    AND (SELECT status = 'PENDING' AND amount = 10 AND image_path = t.v('ci_path') FROM public.line_payment_slips WHERE id = (t.v('ci_sort')::jsonb ->> 'slip_id')::uuid)
    AND (t.bill('ci_bill')).paid_amount = 0
    AND (SELECT kind = 'SLIP' AND slip_id = (t.v('ci_sort')::jsonb ->> 'slip_id')::uuid FROM public.line_chat_images WHERE id = t.v('ci_img')::uuid));
SELECT t.check('CHATIMG', '... the shop is told like a slip from the pay form',
    EXISTS (SELECT 1 FROM public.notifications WHERE event_key = 'LINE_SLIP:' || (t.v('ci_sort')::jsonb ->> 'slip_id') || ':' || t.u('owner')));
SELECT t.check('CHATIMG', 'sort again: ALREADY', public.line_chat_image_sort(t.v('uc'), t.v('ci_img')::uuid, 'OTHER', NULL, NULL, NULL) ->> 'result' = 'ALREADY');
SELECT t.check('CHATIMG', 'the shop opens it from the slip list as before (a member with the bills menu)',
    EXISTS (SELECT 1 FROM jsonb_array_elements((t.ok('CHATIMG', 'slip list', 'cashier', $q$select public.line_slips_list('PENDING', 100, 0)$q$)) -> 'rows') r
             WHERE r ->> 'id' = t.v('ci_sort')::jsonb ->> 'slip_id' AND r ->> 'image_path' = t.v('ci_path')));

-- the pay form still works the same (its shared part moved to _line_slip_record)
SELECT t.check('CHATIMG', 'pay form slip: a picture outside the bill folder is still refused',
    public.line_slip_submit(t.v('uc'), t.v('ci_bill')::uuid, 5, t.v('ci_path'), NULL) ->> 'result' = 'INVALID_INPUT');

-- right after ชำระเงิน: "paying" (the press is in line_messages)
INSERT INTO public.line_messages (contact_id, direction, webhook_event_id, message_type, text, event_at)
VALUES (t.v('ci_contact')::uuid, 'IN', 'ci-pay-press', 'POSTBACK', 'kind=menu&a=pay', now());
SELECT t.check('CHATIMG', 'who: pressed ชำระเงิน a moment ago = paying', (public.line_chat_image_who(t.v('uc'), 'kind=menu&a=pay') ->> 'paying')::boolean);

-- another picture: a house plan, kept for the shop and the shop told
SELECT t.set('ci_img2', public.line_chat_image_save(t.v('uc'), '700002', t.v('ci_contact') || '/' || gen_random_uuid() || '.png', 'UNSORTED', NULL) ->> 'id');
SELECT t.set('ci_other', public.line_chat_image_sort(t.v('uc'), t.v('ci_img2')::uuid, 'OTHER', NULL, NULL, NULL) ->> 'result');
SELECT t.check('CHATIMG', 'sort OTHER: kept as a picture',
    t.v('ci_other') = 'OK' AND (SELECT kind FROM public.line_chat_images WHERE id = t.v('ci_img2')::uuid) = 'OTHER');
-- a new friend nobody confirmed yet sends a house plan: kept, the owner told (once in a while per person)
INSERT INTO public.line_contacts (line_user_id, status, followed, display_name) VALUES ('U' || md5('chatimg-friend'), 'UNLINKED', true, 'ลูกค้าใหม่');
SELECT t.set('ci_friend', (SELECT id::text FROM public.line_contacts WHERE line_user_id = 'U' || md5('chatimg-friend')));
SELECT t.set('ci_friend_save', public.line_chat_image_save('U' || md5('chatimg-friend'), '700009', t.v('ci_friend') || '/' || gen_random_uuid() || '.jpg', 'OTHER', NULL) ->> 'result');
SELECT t.check('CHATIMG', 'a friend''s picture: kept as OTHER, the owner gets a notice in the app',
    t.v('ci_friend_save') = 'OK'
    AND EXISTS (SELECT 1 FROM public.notifications WHERE event_type = 'LINE_IMAGE' AND entity_id = t.v('ci_friend')::uuid
                AND title = 'ลูกค้าส่งรูปทาง LINE' AND body LIKE 'ลูกค้าใหม่%'));
SELECT t.check('CHATIMG', 'the picture notice may go to LINE by each person''s switch',
    'LINE_IMAGE' = ANY (public._line_owner_alert_types()) AND 'LINE_IMAGE' = ANY (public._line_staff_alert_types()));

-- the shop's page of that person
SELECT t.check('CHATIMG', 'list: the owner sees both pictures, newest first',
    (SELECT jsonb_array_length(r) = 2 AND r -> 0 ->> 'id' = t.v('ci_img2')
       FROM (SELECT t.ok('CHATIMG', 'list', 'owner', format($q$select public.line_chat_images_list(%L::uuid)$q$, t.v('ci_contact'))) r) x));
SELECT t.err('CHATIMG', 'list: not for someone signed out', 'owner',
    format($q$select public.line_chat_images_list(%L::uuid)$q$, t.v('ci_contact')), 'permission denied', 'anon');

-- the owner's picture as an expense
SELECT t.set('ci_owner_line', t.lf_link('owner', '8'));
SELECT t.set('ci_owner_contact', (SELECT id::text FROM public.line_contacts WHERE line_user_id = t.v('ci_owner_line')));
SELECT t.set('ci_img3', public.line_chat_image_save(t.v('ci_owner_line'), '700003', t.v('ci_owner_contact') || '/' || gen_random_uuid() || '.jpg', 'UNSORTED',
    '{"type":"RECEIPT","title":"น้ำมันรถส่งของ"}'::jsonb) ->> 'id');
SELECT t.check('CHATIMG', 'finance: only the owner''s LINE',
    public.line_chat_image_finance(t.v('uc'), t.v('ci_img3')::uuid, 'EXPENSE', 'FUEL', 120, 'CASH', NULL) ->> 'result' = 'NOT_OWNER');
SELECT t.set('ci_fin', public.line_chat_image_finance(t.v('ci_owner_line'), t.v('ci_img3')::uuid, 'EXPENSE', 'FUEL', 120, 'CASH', NULL)::text);
SELECT t.check('CHATIMG', 'finance: an expense of 120 with the note read from the picture; the picture says which entry',
    t.v('ci_fin')::jsonb ->> 'result' = 'OK'
    AND EXISTS (SELECT 1 FROM public.expense_entries WHERE expense_no = t.v('ci_fin')::jsonb ->> 'doc_no' AND amount = 120 AND note = 'น้ำมันรถส่งของ')
    AND (SELECT kind = 'FINANCE' AND finance_doc = t.v('ci_fin')::jsonb ->> 'doc_no' FROM public.line_chat_images WHERE id = t.v('ci_img3')::uuid));
SELECT t.check('CHATIMG', 'finance again: ALREADY, no second entry',
    public.line_chat_image_finance(t.v('ci_owner_line'), t.v('ci_img3')::uuid, 'EXPENSE', 'FUEL', 120, 'CASH', NULL) ->> 'result' = 'ALREADY'
    AND (SELECT count(*) FROM public.expense_entries WHERE note = 'น้ำมันรถส่งของ') = 1);

SELECT t.check('CHATIMG', 'grants: the table and helpers are internal; the chat functions are the server''s; the list is for signed-in',
    NOT has_table_privilege('authenticated', 'public.line_chat_images', 'SELECT')
    AND NOT has_function_privilege('service_role', 'public._line_slip_record(public.line_contacts, uuid, numeric, text, uuid, jsonb)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.line_chat_image_sort(text, uuid, text, uuid, numeric, jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.line_chat_image_save(text, text, text, text, jsonb)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.line_chat_images_list(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.line_chat_images_list(uuid)', 'EXECUTE'));

-- leave the shared LINE people as they were
DELETE FROM public.line_chat_images WHERE contact_id IN (t.v('ci_owner_contact')::uuid, t.v('ci_friend')::uuid);
SELECT t.lf_unlink('owner');
