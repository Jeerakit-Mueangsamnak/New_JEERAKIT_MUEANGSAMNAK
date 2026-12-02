-- Rule tests for supabase/migrations/20261202120000_line_staff_alerts_v1.sql + 20261202140000_line_owner_alerts_audit_v1.sql (owner 2026-12-02).
-- การแจ้งเตือน › พนักงานในระบบ / พนักงานนอกระบบ: one person at a time, each notice switched on or off for that
-- person (due dates with their own lead time); nobody gets a notice they were not given; the owner as before.
-- Uses t.lf_link / t.lf_unlink (63_line_forms.sql), t.staff / t.dispatch (55_line_job_steps.sql), t.issue + t.v('uc') (72, 73).
\set ON_ERROR_STOP 1

SELECT t.set('sa_owner_line', t.lf_link('owner', '7'));
SELECT t.set('sa_cash_line', t.lf_link('cashier', '4'));
INSERT INTO public.line_contacts (line_user_id, staff_id, status, followed, linked_at)
VALUES ('U' || repeat('7', 31) || '1', t.staff('sa_one'), 'LINKED', true, now()),
       ('U' || repeat('7', 31) || '2', t.staff('sa_two'), 'LINKED', true, now());
SELECT t.set('sa_owner_c', (SELECT id::text FROM public.line_contacts WHERE profile_id = t.u('owner') AND status = 'LINKED'));
SELECT t.set('sa_cash_c', (SELECT id::text FROM public.line_contacts WHERE profile_id = t.u('cashier') AND status = 'LINKED'));
SELECT t.set('sa_one_c', (SELECT id::text FROM public.line_contacts WHERE staff_id = t.staff('sa_one') AND status = 'LINKED'));
SELECT t.set('sa_two_c', (SELECT id::text FROM public.line_contacts WHERE staff_id = t.staff('sa_two') AND status = 'LINKED'));
UPDATE public.notifications SET line_fanout_at = now() WHERE line_fanout_at IS NULL;

-- 1. The two lists (OWNER only)
SELECT t.set('sa_members', t.ok('ALERTS', 'owner lists พนักงานในระบบ', 'owner', $q$select public.line_alert_people('MEMBERS')$q$)::text);
SELECT t.check('ALERTS', 'in-system list: the linked cashier, never the owner, nothing switched on yet',
    EXISTS (SELECT 1 FROM jsonb_array_elements(t.v('sa_members')::jsonb) p WHERE p ->> 'id' = t.u('cashier')::text AND p -> 'alerts' = '{}'::jsonb)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t.v('sa_members')::jsonb) p WHERE p ->> 'id' = t.u('owner')::text));
SELECT t.check('ALERTS', 'outside list: the staff list with their EMP code',
    EXISTS (SELECT 1 FROM jsonb_array_elements(t.ok('ALERTS', 'owner lists พนักงานนอกระบบ', 'owner', $q$select public.line_alert_people('STAFF')$q$)) p
             WHERE p ->> 'id' = t.staff('sa_one')::text AND p ->> 'code' ~ '^EMP[0-9]{3}$'));
SELECT t.err('ALERTS', 'a member cannot see the lists', 'cashier', $q$select public.line_alert_people('MEMBERS')$q$, 'FORBIDDEN');
SELECT t.err('ALERTS', 'a member cannot save', 'cashier',
    format($q$select public.line_alert_prefs_save('STAFF', %L::uuid, '{}'::jsonb)$q$, t.staff('sa_one')), 'FORBIDDEN');

-- 2. Save: the database checks keys and ranges; the owner is not a staff member
SELECT t.err('ALERTS', 'unknown notice refused', 'owner',
    format($q$select public.line_alert_prefs_save('MEMBERS', %L::uuid, '{"SECRET":{"enabled":true}}'::jsonb)$q$, t.u('cashier')), 'INVALID_ALERTS');
SELECT t.err('ALERTS', 'lead time out of range refused', 'owner',
    format($q$select public.line_alert_prefs_save('MEMBERS', %L::uuid, '{"PAYMENT_DUE":{"enabled":true,"leadMinutes":3}}'::jsonb)$q$, t.u('cashier')), 'INVALID_ALERTS');
SELECT t.err('ALERTS', 'a lead time on a notice without one refused', 'owner',
    format($q$select public.line_alert_prefs_save('MEMBERS', %L::uuid, '{"LOW_STOCK":{"enabled":true,"leadMinutes":60}}'::jsonb)$q$, t.u('cashier')), 'INVALID_ALERTS');
SELECT t.err('ALERTS', 'the owner is not on the staff pages', 'owner',
    format($q$select public.line_alert_prefs_save('MEMBERS', %L::uuid, '{}'::jsonb)$q$, t.u('owner')), 'PERSON_NOT_FOUND');
SELECT t.check('ALERTS', 'save the cashier: low stock + appointments (2 days before), answered with what was saved',
    t.ok('ALERTS', 'save cashier', 'owner', format($q$select public.line_alert_prefs_save('MEMBERS', %L::uuid,
        '{"LOW_STOCK":{"enabled":true},"APPOINTMENT_DUE":{"enabled":true,"leadMinutes":2880},"LINE_SLIP":{"enabled":false}}'::jsonb)$q$, t.u('cashier')))
    -> 'LOW_STOCK' ->> 'enabled' = 'true');
SELECT t.ok('ALERTS', 'save staff two: own appointments 2 days before', 'owner', format($q$select public.line_alert_prefs_save('STAFF', %L::uuid,
    '{"APPOINTMENT_DUE":{"enabled":true,"leadMinutes":2880}}'::jsonb)$q$, t.staff('sa_two')));
SELECT t.ok('ALERTS', 'save staff one: slips only', 'owner', format($q$select public.line_alert_prefs_save('STAFF', %L::uuid,
    '{"LINE_SLIP":{"enabled":true}}'::jsonb)$q$, t.staff('sa_one')));
SELECT t.check('ALERTS', 'saving again replaces (one row per person)',
    (SELECT count(*) FROM public.line_alert_prefs WHERE profile_id = t.u('cashier')) = 1
    AND (t.ok('ALERTS', 'save cashier again', 'owner', format($q$select public.line_alert_prefs_save('MEMBERS', %L::uuid,
        '{"LOW_STOCK":{"enabled":true},"APPOINTMENT_DUE":{"enabled":true,"leadMinutes":2880}}'::jsonb)$q$, t.u('cashier'))) ? 'LINE_SLIP') = false
    AND (SELECT count(*) FROM public.line_alert_prefs WHERE profile_id = t.u('cashier')) = 1);

-- 3. In-app notices: a low-stock notice made for the owner and for the cashier (same event)
SELECT public._notify('SA-LOW:1', 'LOW_STOCK', 'WARNING', t.u('owner'), NULL, 'PRODUCT', gen_random_uuid(), 'สินค้าใกล้หมด', 'เหลือ 2');
SELECT public._notify('SA-LOW:1', 'LOW_STOCK', 'WARNING', t.u('cashier'), NULL, 'PRODUCT', gen_random_uuid(), 'สินค้าใกล้หมด', 'เหลือ 2');
SELECT public._notify('SA-LINK:1', 'LINE_LINKED', 'INFO', t.u('owner'), NULL, 'LINE_CONTACT', gen_random_uuid(), 'ผูกแล้ว', 'x');
SELECT t.set('sa_n_owner', (SELECT id::text FROM public.notifications WHERE event_key = 'SA-LOW:1' AND recipient_user_id = t.u('owner')));
SELECT t.set('sa_n_cash', (SELECT id::text FROM public.notifications WHERE event_key = 'SA-LOW:1' AND recipient_user_id = t.u('cashier')));
SELECT t.set('sa_claim', (SELECT array_agg(notification_id ORDER BY notification_id)::text FROM public.line_notifications_claim(50)));
SELECT t.check('ALERTS', 'claim hands over both low-stock notices, not the ones nobody gets on LINE',
    t.v('sa_claim')::uuid[] @> ARRAY[t.v('sa_n_owner')::uuid, t.v('sa_n_cash')::uuid]
    AND NOT (t.v('sa_claim')::uuid[] @> ARRAY[(SELECT id FROM public.notifications WHERE event_key = 'SA-LINK:1')]));
SELECT t.check('ALERTS', 'owner''s notice: the owner (own key) and the cashier who switched it on',
    (SELECT array_agg(contact_id ORDER BY contact_id) FROM public.line_notification_recipients(t.v('sa_n_owner')::uuid))
    = (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[t.v('sa_owner_c')::uuid, t.v('sa_cash_c')::uuid]) x)
    AND (SELECT dedupe_key FROM public.line_notification_recipients(t.v('sa_n_owner')::uuid) WHERE contact_id = t.v('sa_owner_c')::uuid)
        = 'N:' || t.v('sa_n_owner') || ':' || t.v('sa_owner_c'));
SELECT t.check('ALERTS', 'the cashier gets this event once: both notices give the same key',
    (SELECT dedupe_key FROM public.line_notification_recipients(t.v('sa_n_owner')::uuid) WHERE contact_id = t.v('sa_cash_c')::uuid)
    = (SELECT dedupe_key FROM public.line_notification_recipients(t.v('sa_n_cash')::uuid) WHERE contact_id = t.v('sa_cash_c')::uuid)
    AND NOT EXISTS (SELECT 1 FROM public.line_notification_recipients(t.v('sa_n_cash')::uuid) WHERE contact_id = t.v('sa_owner_c')::uuid));
SELECT t.check('ALERTS', 'staff who did not switch it on get nothing (no "all staff")',
    NOT EXISTS (SELECT 1 FROM public.line_notification_recipients(t.v('sa_n_owner')::uuid)
                 WHERE contact_id IN (t.v('sa_one_c')::uuid, t.v('sa_two_c')::uuid)));

-- a slip notice (one per owner, key ends with the owner): staff one has it on; the owner has a LINE message of its own
SELECT public._notify('LINE_SLIP:sa1:' || t.u('owner'), 'LINE_SLIP', 'WARNING', t.u('owner'), NULL, 'BILL', gen_random_uuid(), 'ลูกค้าแนบสลิป', 'x');
SELECT t.set('sa_n_slip', (SELECT id::text FROM public.notifications WHERE event_key = 'LINE_SLIP:sa1:' || t.u('owner')));
SELECT t.check('ALERTS', 'slip notice: staff one (outside the system) only',
    (SELECT array_agg(contact_id) FROM public.line_notification_recipients(t.v('sa_n_slip')::uuid)) = ARRAY[t.v('sa_one_c')::uuid]
    AND (SELECT dedupe_key FROM public.line_notification_recipients(t.v('sa_n_slip')::uuid))
        = 'NS:' || md5('LINE_SLIP:LINE_SLIP:sa1') || ':' || t.v('sa_one_c'));

-- the พนักงาน switch at the top stops every staff notice; the owner's switch stops the owner's
UPDATE public.store_settings SET policies = jsonb_set(policies, '{line,staffAlerts}', '{"enabled": false}') WHERE singleton;
SELECT t.check('ALERTS', 'staff switch off: only the owner',
    (SELECT array_agg(contact_id) FROM public.line_notification_recipients(t.v('sa_n_owner')::uuid)) = ARRAY[t.v('sa_owner_c')::uuid]
    AND NOT EXISTS (SELECT 1 FROM public.line_notification_recipients(t.v('sa_n_slip')::uuid)));
UPDATE public.store_settings SET policies = policies #- '{line,staffAlerts}' WHERE singleton;
UPDATE public.store_settings SET policies = jsonb_set(policies, '{line,ownerAlerts}', '{"enabled": false}') WHERE singleton;
SELECT t.check('ALERTS', 'owner switch off: the owner gets nothing, the cashier still does',
    (SELECT array_agg(contact_id) FROM public.line_notification_recipients(t.v('sa_n_owner')::uuid)) = ARRAY[t.v('sa_cash_c')::uuid]);
UPDATE public.store_settings SET policies = policies #- '{line,ownerAlerts}' #- '{line,staffAlerts}' WHERE singleton;

-- 4. Due dates by each person's own switches: staff two only their own job, the cashier every appointment
SELECT t.set('sa_hour', COALESCE((SELECT policies #>> '{line,reminderHour}' FROM public.store_settings WHERE singleton), ''));
UPDATE public.store_settings SET policies = jsonb_set(policies, '{line,reminderHour}', '0') WHERE singleton;
SELECT t.set('sa_apt_two', (t.ok('ALERTS', 'job for staff two tomorrow', 'owner', $q$select public.appointment_save(NULL,
    jsonb_build_object('appointment_type', 'DELIVERY', 'title', 'งานของคนที่สอง',
                       'start_datetime', (now() + interval '1 day')::text, 'end_datetime', (now() + interval '1 day 1 hour')::text))$q$)
    -> 'appointment' ->> 'id'));
SELECT t.dispatch(t.v('sa_apt_two')::uuid, 'sa_two');
SELECT t.set('sa_apt_free', (t.ok('ALERTS', 'job of nobody tomorrow', 'owner', $q$select public.appointment_save(NULL,
    jsonb_build_object('appointment_type', 'DELIVERY', 'title', 'งานยังไม่สั่ง',
                       'start_datetime', (now() + interval '1 day')::text, 'end_datetime', (now() + interval '1 day 1 hour')::text))$q$)
    -> 'appointment' ->> 'id'));
SELECT t.check('ALERTS', 'staff two: their own job, not the job of nobody',
    EXISTS (SELECT 1 FROM public.line_team_reminders_due() r WHERE r.contact_id = t.v('sa_two_c')::uuid AND r.source_id = t.v('sa_apt_two')::uuid)
    AND NOT EXISTS (SELECT 1 FROM public.line_team_reminders_due() r WHERE r.contact_id = t.v('sa_two_c')::uuid AND r.source_id = t.v('sa_apt_free')::uuid));
SELECT t.check('ALERTS', 'the cashier (in the system): both appointments; staff one (slips only): none; the owner: both',
    (SELECT count(*) FROM public.line_team_reminders_due() r WHERE r.contact_id = t.v('sa_cash_c')::uuid
      AND r.source_id IN (t.v('sa_apt_two')::uuid, t.v('sa_apt_free')::uuid)) = 2
    AND NOT EXISTS (SELECT 1 FROM public.line_team_reminders_due() r WHERE r.contact_id = t.v('sa_one_c')::uuid)
    AND (SELECT count(*) FROM public.line_team_reminders_due() r WHERE r.contact_id = t.v('sa_owner_c')::uuid AND r.audience = 'OWNER'
      AND r.source_id IN (t.v('sa_apt_two')::uuid, t.v('sa_apt_free')::uuid)) = 2);
SELECT t.ok('ALERTS', 'staff two: 1 hour before', 'owner', format($q$select public.line_alert_prefs_save('STAFF', %L::uuid,
    '{"APPOINTMENT_DUE":{"enabled":true,"leadMinutes":60}}'::jsonb)$q$, t.staff('sa_two')));
SELECT t.check('ALERTS', 'a lead time shorter than the job: not yet',
    NOT EXISTS (SELECT 1 FROM public.line_team_reminders_due() r WHERE r.contact_id = t.v('sa_two_c')::uuid));
UPDATE public.store_settings
   SET policies = CASE WHEN t.v('sa_hour') = '' THEN policies #- '{line,reminderHour}'
                       ELSE jsonb_set(policies, '{line,reminderHour}', to_jsonb(t.v('sa_hour')::integer)) END
 WHERE singleton;

-- 4b. แจ้งเตือนเจ้าของ (20261202140000): the owner's own switch per notice; nothing saved yet = everything on
SELECT t.check('ALERTS', 'owner page: the linked owner, every notice on before anything is saved',
    (SELECT (SELECT count(*) FROM jsonb_each(p -> 'alerts') e WHERE (e.value ->> 'enabled')::boolean) = 15 -- 15 since ลูกค้าส่งรูปทาง LINE (20261203120000)
       FROM jsonb_array_elements(t.ok('ALERTS', 'owner lists the owner page', 'owner', $q$select public.line_alert_people('OWNERS')$q$)) p
      WHERE p ->> 'id' = t.u('owner')::text));
SELECT t.err('ALERTS', 'a member cannot be saved on the owner page', 'owner',
    format($q$select public.line_alert_prefs_save('OWNERS', %L::uuid, '{}'::jsonb)$q$, t.u('cashier')), 'PERSON_NOT_FOUND');
SELECT t.ok('ALERTS', 'owner: low stock off, slips off, appointments 1 hour before, the rest on', 'owner', format($q$select public.line_alert_prefs_save('OWNERS', %L::uuid,
    '{"LOW_STOCK":{"enabled":false},"LINE_SLIP":{"enabled":false},"APPOINTMENT_DUE":{"enabled":true,"leadMinutes":60},
      "PAYMENT_DUE":{"enabled":true},"DELIVERY_DUE":{"enabled":true},"LINE_PAY_TAP":{"enabled":true}}'::jsonb)$q$, t.u('owner')));
SELECT public._notify('SA-LOW:2', 'LOW_STOCK', 'WARNING', t.u('owner'), NULL, 'PRODUCT', gen_random_uuid(), 'สินค้าใกล้หมด', 'เหลือ 1');
SELECT t.check('ALERTS', 'owner switched low stock off: not on the owner''s LINE, the cashier still gets it',
    NOT EXISTS (SELECT 1 FROM public.line_notification_recipients((SELECT id FROM public.notifications WHERE event_key = 'SA-LOW:2'))
                 WHERE contact_id = t.v('sa_owner_c')::uuid)
    AND EXISTS (SELECT 1 FROM public.line_notification_recipients((SELECT id FROM public.notifications WHERE event_key = 'SA-LOW:2'))
                 WHERE contact_id = t.v('sa_cash_c')::uuid));
SELECT t.check('ALERTS', 'owner appointments 1 hour before: tomorrow''s jobs are not due yet for the owner',
    NOT EXISTS (SELECT 1 FROM public.line_team_reminders_due() r WHERE r.contact_id = t.v('sa_owner_c')::uuid
                 AND r.source_id IN (t.v('sa_apt_two')::uuid, t.v('sa_apt_free')::uuid)));
SELECT public._notify('SA-APT:1', 'APPOINTMENT_DUE', 'INFO', t.u('owner'), NULL, 'APPOINTMENT', t.v('sa_apt_two')::uuid, 'นัด', 'พรุ่งนี้');
SELECT t.check('ALERTS', 'the in-app due-date notice no longer reaches the owner''s LINE too (timed round only)',
    NOT EXISTS (SELECT 1 FROM public.line_notification_recipients((SELECT id FROM public.notifications WHERE event_key = 'SA-APT:1'))));
SELECT t.set('sa_slip_bill', (t.ok('ALERTS', 'bill for the slip check', 'cashier', t.issue('slip_prod', 1, 'key-staff-alerts-slip', NULL, false, true))) -> 'bill' ->> 'id');
SELECT t.set('sa_slip', public.line_slip_submit(t.v('uc'), t.v('sa_slip_bill')::uuid, 5, t.v('sa_slip_bill') || '/' || gen_random_uuid() || '.jpg',
    '[{"type":"text","text":"ลูกค้าแนบสลิป"}]'::jsonb) ->> 'slip_id');
SELECT t.check('ALERTS', 'owner switched slips off: no owner LINE message for the slip, the in-app notice stays',
    NOT EXISTS (SELECT 1 FROM public.line_deliveries WHERE dedupe_key LIKE 'SLIP:' || t.v('sa_slip') || ':%')
    AND EXISTS (SELECT 1 FROM public.notifications WHERE event_key = 'LINE_SLIP:' || t.v('sa_slip') || ':' || t.u('owner')));
SELECT t.check('ALERTS', 'owner helpers are internal',
    NOT has_function_privilege('authenticated', 'public._line_owner_alerts(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public._line_owner_wants(uuid, text)', 'EXECUTE'));
SELECT t.ok('ALERTS', 'put back: reject the test slip', 'cashier',
    format($q$select public.line_slip_reject(%L::uuid, 'ทดสอบ', '[{"type":"text","text":"ทดสอบ"}]'::jsonb)$q$, t.v('sa_slip')));
DELETE FROM public.line_alert_prefs WHERE profile_id = t.u('owner');

-- 5. The old shop-wide staff switches are gone
SELECT t.err_admin('ALERTS', 'policies.line.notify is refused',
    $q$UPDATE public.store_settings SET policies = jsonb_set(policies, '{line,notify}', '{"LOW_STOCK": true}') WHERE singleton$q$, 'INVALID_POLICY');
SELECT t.err_admin('ALERTS', 'policies.line.staffReminders is refused',
    $q$UPDATE public.store_settings SET policies = jsonb_set(policies, '{line,staffReminders}', '{}') WHERE singleton$q$, 'INVALID_POLICY');

SELECT t.check('ALERTS', 'grants: pages for signed-in (OWNER checked inside), the table and the LINE side for the server only',
    has_function_privilege('authenticated', 'public.line_alert_people(text)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.line_alert_prefs_save(text, uuid, jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.line_alert_prefs_save(text, uuid, jsonb)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.line_notification_recipients(uuid)', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.line_notification_recipients(uuid)', 'EXECUTE')
    AND NOT has_table_privilege('authenticated', 'public.line_alert_prefs', 'SELECT')
    AND NOT has_table_privilege('anon', 'public.line_alert_prefs', 'SELECT'));

-- put back
DELETE FROM public.line_alert_prefs WHERE profile_id = t.u('cashier') OR staff_id IN (t.staff('sa_one'), t.staff('sa_two'));
UPDATE public.line_contacts SET status = 'UNLINKED', staff_id = NULL, unlinked_at = now(), unlink_reason = 'test', updated_at = now()
 WHERE staff_id IN (t.staff('sa_one'), t.staff('sa_two')) AND status = 'LINKED';
SELECT t.lf_unlink('owner'), t.lf_unlink('cashier');
