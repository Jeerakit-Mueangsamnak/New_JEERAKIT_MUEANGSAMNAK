-- Job steps + withdraw over LINE, sent to a staff member of the shop's list (shop_staff, no app account:
-- migrations 20261129100000 + 20261129120000; was the driver test of 20261015090000). Uses the harness of
-- 00_setup.sql. Webhook RPCs are called as the server (postgres), like 50_line_security.sql. The staff LINE
-- links made here are undone at the end of 56_appointment_delete_unassign.sql, which uses the same helpers.
\set ON_ERROR_STOP 1

-- t.staff('finance') = the shop_staff row 'Finance' (made on first use, own EMP code); t.job_link links its LINE.
CREATE FUNCTION t.staff(p_key text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
    v_id uuid;
BEGIN
    IF t.v('staff_' || p_key) IS NULL THEN
        INSERT INTO public.shop_staff (name) VALUES (initcap(p_key)) RETURNING id INTO v_id;
        PERFORM t.set('staff_' || p_key, v_id::text);
    END IF;
    RETURN t.v('staff_' || p_key)::uuid;
END;
$$;
CREATE FUNCTION t.job_link(p_key text, p_digit text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO public.line_contacts (line_user_id, staff_id, status, followed, linked_at)
    SELECT 'U' || repeat('9', 31) || p_digit, t.staff(p_key), 'LINKED', true, now()
     WHERE NOT EXISTS (SELECT 1 FROM public.line_contacts c WHERE c.staff_id = t.staff(p_key) AND c.status = 'LINKED');
    RETURN (SELECT c.line_user_id FROM public.line_contacts c WHERE c.staff_id = t.staff(p_key) AND c.status = 'LINKED');
END;
$$;
CREATE FUNCTION t.job_unlink(p_key text) RETURNS void LANGUAGE sql AS $$
    UPDATE public.line_contacts
       SET status = 'UNLINKED', staff_id = NULL, unlinked_at = now(), unlink_reason = 'test', updated_at = now()
     WHERE staff_id = t.staff(p_key) AND status = 'LINKED';
$$;
SELECT t.set('u_fin', t.job_link('finance', '1')), t.set('u_nom', t.job_link('nomenu', '2'));
SELECT t.check('JOB-STAFF', 'each staff member has a code of their own (EMP…), separate from customers',
    (SELECT staff_code ~ '^EMP[0-9]{3}$' FROM public.shop_staff WHERE id = t.staff('finance'))
    AND (SELECT staff_code FROM public.shop_staff WHERE id = t.staff('finance')) <> (SELECT staff_code FROM public.shop_staff WHERE id = t.staff('nomenu')));

-- A job dispatched to finance (the shop's สั่งงาน = staff member + DISPATCH step), then its LINE task.
SELECT t.set('drv_apt', (t.ok('JOB-SETUP', 'owner creates a job', 'owner', $q$select public.appointment_save(NULL,
    '{"appointment_type":"DELIVERY","title":"ส่งสินค้า ทดสอบ LINE","start_datetime":"2031-05-01T02:00:00Z","end_datetime":"2031-05-01T03:00:00Z"}'::jsonb)$q$)
    -> 'appointment' ->> 'id'));
CREATE FUNCTION t.dispatch(p_apt uuid, p_key text) RETURNS void LANGUAGE sql AS $$
    UPDATE public.appointments
       SET work_order = jsonb_build_object('staff', jsonb_build_object('id', t.staff(p_key), 'name', initcap(p_key)),
           'events', COALESCE(work_order -> 'events', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
               'id', gen_random_uuid(), 'stage', 'DISPATCH', 'status', 'DONE', 'timestamp', now())))
     WHERE id = p_apt;
$$;
CREATE FUNCTION t.job_task(p_apt uuid, p_user text, p_key text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
    v_id uuid := gen_random_uuid();
BEGIN
    PERFORM t.ok('JOB-SETUP', 'task sent to ' || p_user, 'owner', format(
        $q$select public.line_task_create_job(%L::uuid, %L::uuid, 'ส่งสินค้า', NULL, %L::uuid, %L::jsonb, %L)$q$,
        v_id, t.staff(p_user), p_apt, jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'งาน ' || v_id)), p_key));
    RETURN v_id;
END;
$$;
CREATE FUNCTION t.events(p_apt uuid) RETURNS jsonb LANGUAGE sql AS $$
    SELECT COALESCE(work_order -> 'events', '[]'::jsonb) FROM public.appointments WHERE id = p_apt;
$$;

-- ---------------------------------------------------------------- who a job can be sent to
SELECT t.set('staff_list', t.ok('JOB-STAFF', 'the dispatch window reads the staff list', 'owner', $q$select public.line_job_staff_list()$q$)::text);
SELECT t.check('JOB-STAFF', 'staff of the list with LINE linked are listed by name; app members are not',
    t.v('staff_list')::jsonb @> jsonb_build_array(jsonb_build_object('id', t.staff('finance'), 'name', 'Finance'))
    AND t.v('staff_list')::jsonb @> jsonb_build_array(jsonb_build_object('id', t.staff('nomenu'), 'name', 'Nomenu'))
    AND NOT t.v('staff_list')::jsonb @> jsonb_build_array(jsonb_build_object('id', t.u('owner'))), t.v('staff_list'));
SELECT t.check('JOB-STAFF', 'a staff member without LINE is not listed',
    NOT t.v('staff_list')::jsonb @> jsonb_build_array(jsonb_build_object('id', t.staff('idle'))));
SELECT t.err('JOB-STAFF', 'the list needs an ACTIVE member', 'pending', $q$select public.line_job_staff_list()$q$, 'FORBIDDEN');

SELECT t.dispatch(t.v('drv_apt')::uuid, 'finance');
SELECT t.set('other_task', gen_random_uuid()::text);
SELECT t.err('JOB-STAFF', 'the LINE job must go to the staff member the job was dispatched to', 'owner', format(
    $q$select public.line_task_create_job(%L::uuid, %L::uuid, 'x', NULL, %L::uuid, %L::jsonb, 'job-key-other')$q$,
    t.v('other_task'), t.staff('nomenu'), t.v('drv_apt'), jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'งาน ' || t.v('other_task')))),
    'STAFF_NOT_DISPATCHED');
SELECT t.set('task1', t.job_task(t.v('drv_apt')::uuid, 'finance', 'job-key-0001')::text);
SELECT t.check('JOB-STAFF', 'the task is a job of that staff member and is queued to their own LINE',
    (SELECT job AND staff_id = t.staff('finance') AND assignee_id IS NULL FROM public.line_tasks WHERE id = t.v('task1')::uuid)
    AND EXISTS (SELECT 1 FROM public.line_deliveries d JOIN public.line_contacts c ON c.id = d.contact_id
                 WHERE d.task_id = t.v('task1')::uuid AND d.template_key = 'TASK_NEW' AND c.staff_id = t.staff('finance')));
SELECT t.check('JOB-STAFF', 'a job is not a quick task (สั่งงานด่วน list)',
    NOT (t.ok('JOB-STAFF', 'the quick task list', 'owner', $q$select public.line_tasks_list()$q$) -> 'rows')
        @> jsonb_build_array(jsonb_build_object('id', t.v('task1'))));

-- ---------------------------------------------------------------- steps from LINE
SELECT t.check('JOB-STEP', 'a step before รับงาน is refused',
    public.line_task_step(t.v('u_fin'), t.v('task1')::uuid, 'PREPARE') ->> 'result' = 'NOT_ACCEPTED');
SELECT t.set('acc1', public.line_task_postback(t.v('u_fin'), t.v('task1')::uuid, 'ACCEPT')::text);
SELECT t.check('JOB-STEP', 'รับงาน records ACCEPT and names the next step',
    t.v('acc1')::jsonb ->> 'result' = 'ACCEPTED' AND t.v('acc1')::jsonb ->> 'next_stage' = 'PREPARE'
    AND (SELECT count(*) FROM jsonb_array_elements(t.events(t.v('drv_apt')::uuid)) e WHERE e ->> 'stage' = 'ACCEPT') = 1, t.v('acc1'));
SELECT t.set('acc_time', (SELECT e ->> 'timestamp' FROM jsonb_array_elements(t.events(t.v('drv_apt')::uuid)) e WHERE e ->> 'stage' = 'ACCEPT'));
SELECT t.check('JOB-STEP', 'pressing รับงาน again adds nothing',
    public.line_task_postback(t.v('u_fin'), t.v('task1')::uuid, 'ACCEPT') ->> 'result' = 'ALREADY'
    AND jsonb_array_length(t.events(t.v('drv_apt')::uuid)) = 2);
SELECT t.check('JOB-STEP', '"เสร็จแล้ว" is refused on a job (steps are recorded one by one)',
    public.line_task_postback(t.v('u_fin'), t.v('task1')::uuid, 'DONE') ->> 'result' = 'INVALID_STATE');
SELECT t.check('JOB-STEP', 'a step out of order is refused and the right next step is named',
    (SELECT r ->> 'result' = 'OUT_OF_ORDER' AND r ->> 'next_stage' = 'PREPARE'
       FROM public.line_task_step(t.v('u_fin'), t.v('task1')::uuid, 'TRANSIT') r)
    AND jsonb_array_length(t.events(t.v('drv_apt')::uuid)) = 2);
SELECT t.check('JOB-STEP', 'shop steps (สั่งงาน / ปิดงาน) cannot be pressed from LINE',
    public.line_task_step(t.v('u_fin'), t.v('task1')::uuid, 'CLOSED') ->> 'result' = 'OUT_OF_ORDER'
    AND public.line_task_step(t.v('u_fin'), t.v('task1')::uuid, 'DISPATCH') ->> 'result' IN ('OUT_OF_ORDER', 'ALREADY')
    AND jsonb_array_length(t.events(t.v('drv_apt')::uuid)) = 2);
SELECT t.check('JOB-STEP', 'another staff member cannot press this job',
    public.line_task_step(t.v('u_nom'), t.v('task1')::uuid, 'PREPARE') ->> 'result' = 'NOT_ASSIGNEE'
    AND public.line_task_postback(t.v('u_nom'), t.v('task1')::uuid, 'ACCEPT') ->> 'result' = 'NOT_ASSIGNEE');
SELECT t.set('st1', public.line_task_step(t.v('u_fin'), t.v('task1')::uuid, 'PREPARE')::text);
SELECT t.check('JOB-STEP', 'the next step is recorded with its own time, by the staff member (LINE)',
    t.v('st1')::jsonb ->> 'result' = 'STEP_DONE' AND t.v('st1')::jsonb ->> 'next_stage' = 'PREPARED'
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(t.events(t.v('drv_apt')::uuid)) e
                 WHERE e ->> 'stage' = 'PREPARE' AND e ->> 'status' = 'DONE' AND e ->> 'timestamp' IS NOT NULL
                   AND e ->> 'by' = 'Finance (LINE)'), t.v('st1'));
SELECT t.check('JOB-STEP', 'the earlier step time is not rewritten',
    (SELECT e ->> 'timestamp' FROM jsonb_array_elements(t.events(t.v('drv_apt')::uuid)) e WHERE e ->> 'stage' = 'ACCEPT') = t.v('acc_time'));
SELECT t.check('JOB-STEP', 'pressing the same step again adds nothing',
    public.line_task_step(t.v('u_fin'), t.v('task1')::uuid, 'PREPARE') ->> 'result' = 'ALREADY'
    AND jsonb_array_length(t.events(t.v('drv_apt')::uuid)) = 3);
SELECT t.err('JOB-STEP', 'a signed-in member cannot call the LINE step RPC', 'owner',
    format($q$select public.line_task_step('U00000000000000000000000000000000', %L::uuid, 'PREPARE')$q$, t.v('task1')), 'permission denied');

-- ---------------------------------------------------------------- re-dispatch to another staff member
SELECT t.dispatch(t.v('drv_apt')::uuid, 'nomenu');
SELECT t.set('w1', (t.ok('JOB-MOVE', 'withdraw after re-dispatch', 'owner', format(
    $q$select public.line_job_tasks_withdraw(%L::uuid, 'REASSIGN', '[{"type":"text","text":"ถอนงาน: ส่งสินค้า"}]'::jsonb)$q$,
    t.v('drv_apt'))))::text);
SELECT t.check('JOB-MOVE', 'the earlier staff member''s task is cancelled and one withdraw notice is queued to them',
    t.v('w1')::jsonb ->> 'withdrawn' = '1' AND t.v('w1')::jsonb ->> 'queued' = '1'
    AND (SELECT status FROM public.line_tasks WHERE id = t.v('task1')::uuid) = 'CANCELLED'
    AND EXISTS (SELECT 1 FROM public.line_deliveries d JOIN public.line_contacts c ON c.id = d.contact_id
                 WHERE d.dedupe_key = 'W:' || t.v('task1') AND d.template_key = 'TASK_WITHDRAWN' AND c.staff_id = t.staff('finance')
                   AND d.status = 'PENDING'), t.v('w1'));
SELECT t.check('JOB-MOVE', 'the earlier staff member can no longer press steps or รับงาน',
    public.line_task_step(t.v('u_fin'), t.v('task1')::uuid, 'PREPARED') ->> 'result' = 'INVALID_STATE'
    AND public.line_task_postback(t.v('u_fin'), t.v('task1')::uuid, 'ACCEPT') ->> 'result' = 'INVALID_STATE');
SELECT t.check('JOB-MOVE', 'withdrawing again sends nothing more',
    (t.ok('JOB-MOVE', 'second withdraw', 'owner', format(
        $q$select public.line_job_tasks_withdraw(%L::uuid, 'REASSIGN', '[{"type":"text","text":"ถอนงาน"}]'::jsonb)$q$,
        t.v('drv_apt')))) ->> 'withdrawn' = '0'
    AND (SELECT count(*) FROM public.line_deliveries WHERE dedupe_key LIKE 'W:%' AND task_id = t.v('task1')::uuid) = 1);
SELECT t.err('JOB-MOVE', 'withdrawing needs an ACTIVE member (owner 2026-10-26: every ACTIVE member may; one waiting for approval may not)', 'pending',
    format($q$select public.line_job_tasks_withdraw(%L::uuid, 'REASSIGN', '[{"type":"text","text":"x"}]'::jsonb)$q$, t.v('drv_apt')),
    'FORBIDDEN');

SELECT t.set('task2', t.job_task(t.v('drv_apt')::uuid, 'nomenu', 'job-key-0002')::text);
SELECT t.check('JOB-MOVE', 'the new staff member starts again at รับงาน; the earlier steps stay as history',
    public.line_task_postback(t.v('u_nom'), t.v('task2')::uuid, 'ACCEPT') ->> 'next_stage' = 'PREPARE'
    AND (SELECT count(*) FROM jsonb_array_elements(t.events(t.v('drv_apt')::uuid)) e WHERE e ->> 'stage' = 'ACCEPT') = 2
    AND (SELECT count(*) FROM jsonb_array_elements(t.events(t.v('drv_apt')::uuid)) e WHERE e ->> 'stage' = 'PREPARE') = 1);
DO $$
DECLARE
    v_stage text;
    v_r     jsonb;
BEGIN
    FOREACH v_stage IN ARRAY ARRAY['PREPARE', 'PREPARED', 'TRANSIT', 'ARRIVED', 'INSPECT', 'COMPLETED'] LOOP
        v_r := public.line_task_step(t.v('u_nom'), t.v('task2')::uuid, v_stage);
        PERFORM t.check('JOB-MOVE', 'new staff member records ' || v_stage, v_r ->> 'result' = 'STEP_DONE', v_r::text);
    END LOOP;
    PERFORM t.check('JOB-MOVE', 'after the last job step nothing is next and the LINE task is done',
        v_r ->> 'next_stage' IS NULL AND (SELECT status FROM public.line_tasks WHERE id = t.v('task2')::uuid) = 'DONE', v_r::text);
END;
$$;
SELECT t.check('JOB-MOVE', 'LINE steps never close the job or touch bills: the appointment stays open for the shop',
    (SELECT status FROM public.appointments WHERE id = t.v('drv_apt')::uuid) = 'SCHEDULED'
    AND (SELECT bill_id FROM public.appointments WHERE id = t.v('drv_apt')::uuid) IS NULL);

-- ---------------------------------------------------------------- a staff member without LINE / suspended gets nothing
SELECT t.set('own_apt', (t.ok('JOB-SETUP', 'owner creates a job for the no-LINE check', 'owner', $q$select public.appointment_save(NULL,
    '{"appointment_type":"DELIVERY","title":"งานไม่มี LINE","start_datetime":"2031-05-03T02:00:00Z","end_datetime":"2031-05-03T03:00:00Z"}'::jsonb)$q$)
    -> 'appointment' ->> 'id'));
SELECT t.dispatch(t.v('own_apt')::uuid, 'idle');
SELECT t.set('owner_task', gen_random_uuid()::text);
SELECT t.err('JOB-STAFF', 'a staff member without LINE cannot be sent a job', 'owner', format(
    $q$select public.line_task_create_job(%L::uuid, %L::uuid, 'x', NULL, %L::uuid, %L::jsonb, 'job-key-owner')$q$,
    t.v('owner_task'), t.staff('idle'), t.v('own_apt'), jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'งาน ' || t.v('owner_task')))),
    'LINE_CONTACT_NOT_LINKED');
UPDATE public.shop_staff SET active = false WHERE id = t.staff('idle');
SELECT t.err('JOB-STAFF', 'a suspended staff member cannot be sent a job', 'owner', format(
    $q$select public.line_task_create_job(%L::uuid, %L::uuid, 'x', NULL, %L::uuid, %L::jsonb, 'job-key-owner2')$q$,
    t.v('owner_task'), t.staff('idle'), t.v('own_apt'), jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'งาน ' || t.v('owner_task')))),
    'STAFF_NOT_ACTIVE');
UPDATE public.shop_staff SET active = true WHERE id = t.staff('idle');

-- ---------------------------------------------------------------- the staff list (OWNER) and the link like a customer's
SELECT t.set('new_staff', t.ok('STAFF-LIST', 'owner adds a staff member', 'owner', $q$select public.shop_staff_save(NULL, 'สมศรี ขยัน', '081-555-0001')$q$)::text);
SELECT t.check('STAFF-LIST', 'the new staff member gets the next EMP code and a clean phone',
    t.v('new_staff')::jsonb ->> 'staff_code' ~ '^EMP[0-9]{3}$' AND t.v('new_staff')::jsonb ->> 'phone' = '0815550001', t.v('new_staff'));
SELECT t.err('STAFF-LIST', 'a member who is not the owner cannot add staff', 'cashier', $q$select public.shop_staff_save(NULL, 'x', NULL)$q$, 'FORBIDDEN');
SELECT t.err('STAFF-LIST', 'a name is required', 'owner', $q$select public.shop_staff_save(NULL, '  ', NULL)$q$, 'STAFF_NAME_REQUIRED');
SELECT t.set('staff_code1', t.ok('STAFF-LIST', 'owner makes a link code for the new staff member', 'owner',
    format($q$select public.line_link_code_create_staff(%L::uuid)$q$, t.v('new_staff')::jsonb ->> 'id')) ->> 'code');
INSERT INTO public.line_contacts (line_user_id, status, followed) VALUES ('U' || repeat('9', 31) || '7', 'UNLINKED', true);
SELECT t.set('staff_bind', public.line_link_code_consume('U' || repeat('9', 31) || '7', t.v('staff_code1'))::text);
SELECT t.check('STAFF-LIST', 'the code links that LINE to that staff member and waits for the shop (like a customer)',
    t.v('staff_bind')::jsonb ->> 'result' = 'LINKED_STAFF'
    AND (SELECT staff_id = (t.v('new_staff')::jsonb ->> 'id')::uuid AND needs_review AND profile_id IS NULL AND customer_id IS NULL
           FROM public.line_contacts WHERE line_user_id = 'U' || repeat('9', 31) || '7'), t.v('staff_bind'));
SELECT t.check('STAFF-LIST', 'until the shop confirms, the staff member is not offered for jobs',
    NOT (t.ok('STAFF-LIST', 'list', 'owner', $q$select public.line_job_staff_list()$q$)) @> jsonb_build_array(jsonb_build_object('id', t.v('new_staff')::jsonb ->> 'id')));
SELECT t.ok('STAFF-LIST', 'owner confirms the link', 'owner', format($q$select public.line_contact_review_ok(%L::uuid)$q$,
    (SELECT id FROM public.line_contacts WHERE line_user_id = 'U' || repeat('9', 31) || '7')));
SELECT t.check('STAFF-LIST', 'confirmed: offered for jobs and on the staff chat menu',
    (t.ok('STAFF-LIST', 'list again', 'owner', $q$select public.line_job_staff_list()$q$)) @> jsonb_build_array(jsonb_build_object('id', t.v('new_staff')::jsonb ->> 'id'))
    AND (SELECT public._line_rich_menu_kind(c) = 'STAFF' FROM public.line_contacts c WHERE line_user_id = 'U' || repeat('9', 31) || '7'));
SELECT t.err('STAFF-LIST', 'a staff member with a LINE link is not deleted (ระงับ instead)', 'owner',
    format($q$select public.shop_staff_delete(%L::uuid)$q$, t.v('new_staff')::jsonb ->> 'id'), 'STAFF_IN_USE');
SELECT t.set('spare', t.ok('STAFF-LIST', 'owner adds a spare', 'owner', $q$select public.shop_staff_save(NULL, 'ชั่วคราว', NULL)$q$)::text);
SELECT t.set('spare_del', t.ok('STAFF-LIST', 'delete spare', 'owner', format($q$select public.shop_staff_delete(%L::uuid)$q$, t.v('spare')::jsonb ->> 'id'))::text);
SELECT t.check('STAFF-LIST', 'a staff member never used can be deleted',
    (t.v('spare_del')::jsonb ->> 'deleted')::boolean AND NOT EXISTS (SELECT 1 FROM public.shop_staff WHERE id = (t.v('spare')::jsonb ->> 'id')::uuid));
UPDATE public.line_contacts SET status = 'UNLINKED', staff_id = NULL, unlinked_at = now() WHERE line_user_id = 'U' || repeat('9', 31) || '7';

-- ---------------------------------------------------------------- quick task (สั่งงานด่วน) to a staff member
SELECT t.set('qt', gen_random_uuid()::text);
SELECT t.ok('STAFF-TASK', 'owner sends a quick task to a staff member', 'owner', format(
    $q$select public.line_task_create(%L::uuid, %L::uuid, 'เตรียมโต๊ะ', NULL, NULL, NULL, %L::jsonb, 'key-quick-55-1')$q$,
    t.v('qt'), t.staff('nomenu'), jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'งาน ' || t.v('qt')))));
SELECT t.check('STAFF-TASK', 'the staff member presses รับงาน then เสร็จแล้ว in LINE; another staff member cannot',
    public.line_task_postback(t.v('u_nom'), t.v('qt')::uuid, 'ACCEPT') ->> 'result' = 'ACCEPTED'
    AND public.line_task_postback(t.v('u_fin'), t.v('qt')::uuid, 'DONE') ->> 'result' = 'NOT_ASSIGNEE'
    AND public.line_task_postback(t.v('u_nom'), t.v('qt')::uuid, 'DONE') ->> 'result' = 'DONE');
SELECT t.check('STAFF-TASK', '... the shop sees DONE', (SELECT status FROM public.line_tasks WHERE id = t.v('qt')::uuid) = 'DONE');
SELECT t.check('STAFF-TASK', 'the quick task list names the staff member',
    (t.ok('STAFF-TASK', 'list', 'owner', $q$select public.line_tasks_list()$q$) -> 'rows')
        @> jsonb_build_array(jsonb_build_object('id', t.v('qt'), 'assignee', 'Nomenu')));

-- ---------------------------------------------------------------- cancel tells the staff member
SELECT t.set('drv_apt2', (t.ok('JOB-SETUP', 'owner creates a second job', 'owner', $q$select public.appointment_save(NULL,
    '{"appointment_type":"RETURN","title":"เก็บแบบ ทดสอบ LINE","start_datetime":"2031-05-02T02:00:00Z","end_datetime":"2031-05-02T03:00:00Z"}'::jsonb)$q$)
    -> 'appointment' ->> 'id'));
SELECT t.dispatch(t.v('drv_apt2')::uuid, 'finance');
SELECT t.set('task3', t.job_task(t.v('drv_apt2')::uuid, 'finance', 'job-key-0003')::text);
SELECT t.check('JOB-CANCEL', 'a return job follows the return steps',
    public.line_task_postback(t.v('u_fin'), t.v('task3')::uuid, 'ACCEPT') ->> 'next_stage' = 'TRANSIT');
SELECT t.err('JOB-CANCEL', 'a cancel notice is refused while the job is still open', 'owner',
    format($q$select public.line_job_tasks_withdraw(%L::uuid, 'CANCEL', '[{"type":"text","text":"ยกเลิก"}]'::jsonb)$q$, t.v('drv_apt2')),
    'APPOINTMENT_NOT_EDITABLE');
SELECT t.ok('JOB-CANCEL', 'owner cancels the job with a reason', 'owner',
    format($q$select public.appointment_set_status(%L::uuid, 'CANCELLED', 'ลูกค้ายกเลิก')$q$, t.v('drv_apt2')));
SELECT t.check('JOB-CANCEL', 'a cancelled job cannot be stepped even before the notice',
    public.line_task_step(t.v('u_fin'), t.v('task3')::uuid, 'TRANSIT') ->> 'result' = 'INVALID_STATE');
SELECT t.set('w3', (t.ok('JOB-CANCEL', 'cancel notice', 'owner', format(
    $q$select public.line_job_tasks_withdraw(%L::uuid, 'CANCEL', '[{"type":"text","text":"งานถูกยกเลิก: เก็บแบบ"}]'::jsonb)$q$,
    t.v('drv_apt2'))))::text);
SELECT t.check('JOB-CANCEL', 'the responsible staff member is told once and the task is cancelled',
    t.v('w3')::jsonb ->> 'queued' = '1'
    AND (SELECT status FROM public.line_tasks WHERE id = t.v('task3')::uuid) = 'CANCELLED'
    AND EXISTS (SELECT 1 FROM public.line_deliveries WHERE dedupe_key = 'W:' || t.v('task3') AND template_key = 'TASK_CANCELLED'), t.v('w3'));
SELECT t.check('JOB-CANCEL', 'the cancelled job keeps its status and steps (history)',
    (SELECT status FROM public.appointments WHERE id = t.v('drv_apt2')::uuid) = 'CANCELLED'
    AND (SELECT count(*) FROM jsonb_array_elements(t.events(t.v('drv_apt2')::uuid)) e WHERE e ->> 'stage' = 'ACCEPT') = 1);

-- ---------------------------------------------------------------- no driver set-up is left
SELECT t.check('JOB-NO-DRIVER', 'driver columns, functions and the driver list are gone',
    NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'driver_code')
    AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname ILIKE '%driver%')
    AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc ILIKE '%driver%')
    AND NOT (SELECT policies ? 'delivery_drivers' FROM public.store_settings WHERE singleton));
