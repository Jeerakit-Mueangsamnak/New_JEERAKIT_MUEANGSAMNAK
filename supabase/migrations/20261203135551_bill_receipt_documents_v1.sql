-- รับมัดจำ / ใบเสร็จรับเงิน from จัดการบิล (owner 2026-12-03).
-- A receipt document is issued only when money is taken:
--   DEPOSIT  ใบเสร็จรับเงินมัดจำ  the money goes into the bill's deposit only (never cut to sale / shipping / rent first);
--            a bill picked in the list (mode 1) or a new bill issued in the same step (mode 2).
--   PAYMENT  ใบเสร็จรับเงิน       a part payment (งวด) of a bill, cut like every bill payment (payment_receive).
-- Each document keeps its number, document date, money date, the customer's signature and what was printed.
-- A document can be voided with a reason: its money is undone in the same step.

-- ── numbering ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._doc_default_prefix(p_doc_type text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
    SELECT CASE p_doc_type
        WHEN 'QUOTATION' THEN 'QT' WHEN 'RESERVATION' THEN 'RS' WHEN 'BILL' THEN 'BL'
        WHEN 'RECEIPT' THEN 'RCP' WHEN 'REFUND' THEN 'RF'
        WHEN 'CREDIT_NOTE' THEN 'CN' WHEN 'APPOINTMENT' THEN 'AP' WHEN 'STOCK_ADJUSTMENT' THEN 'SA'
        WHEN 'INVENTORY_COUNT' THEN 'IC' WHEN 'DELIVERY' THEN 'DL'
        WHEN 'RETURN' THEN 'RT' WHEN 'EXPENSE' THEN 'EX' WHEN 'OTHER_INCOME' THEN 'OI'
        WHEN 'DEPOSIT_RECEIPT' THEN 'RC' END;
$function$;
ALTER TABLE public.document_sequences DROP CONSTRAINT document_sequences_type_check;
ALTER TABLE public.document_sequences ADD CONSTRAINT document_sequences_type_check CHECK (doc_type = ANY (ARRAY[
    'QUOTATION', 'RESERVATION', 'BILL', 'RECEIPT', 'REFUND', 'CREDIT_NOTE', 'APPOINTMENT', 'STOCK_ADJUSTMENT',
    'INVENTORY_COUNT', 'DELIVERY', 'RETURN', 'EXPENSE', 'OTHER_INCOME', 'DEPOSIT_RECEIPT']));

-- ── documents ───────────────────────────────────────────────────────────────
CREATE TABLE public.bill_receipt_documents (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    doc_no           text NOT NULL UNIQUE,
    kind             text NOT NULL CHECK (kind IN ('DEPOSIT', 'PAYMENT')),
    bill_id          uuid NOT NULL REFERENCES public.bills(id) ON DELETE RESTRICT,
    allocation_id    uuid REFERENCES public.bill_payment_allocations(id) ON DELETE RESTRICT,
    receipt_id       uuid REFERENCES public.payment_receipts(id) ON DELETE RESTRICT,
    amount           numeric(14,2) NOT NULL CHECK (amount > 0),
    deposit_raised   numeric(14,2) NOT NULL DEFAULT 0 CHECK (deposit_raised >= 0),
    tenders          jsonb NOT NULL,
    document_date    date NOT NULL,
    received_on      date NOT NULL,
    signature        text CHECK (signature IS NULL OR (signature LIKE 'data:image/png;base64,%' AND length(signature) <= 400000)),
    snapshot         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(snapshot) = 'object'),
    status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'VOIDED')),
    void_reason      text,
    voided_at        timestamptz,
    voided_by        uuid REFERENCES public.profiles(id) ON DELETE RESTRICT,
    created_at       timestamptz NOT NULL DEFAULT now(),
    created_by       uuid REFERENCES public.profiles(id) ON DELETE RESTRICT DEFAULT auth.uid(),
    CONSTRAINT bill_receipt_documents_void_check CHECK (status = 'ACTIVE' OR (void_reason IS NOT NULL AND voided_at IS NOT NULL))
);
CREATE INDEX bill_receipt_documents_bill_idx ON public.bill_receipt_documents (bill_id, created_at);

ALTER TABLE public.bill_receipt_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bill_receipt_documents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bill_receipt_documents TO authenticated;
CREATE POLICY bill_receipt_documents_select ON public.bill_receipt_documents FOR SELECT TO authenticated
    USING ((SELECT public.has_menu('bills')) OR (SELECT public.has_menu('pos')) OR (SELECT public.has_menu('finance')));

-- ── issue ───────────────────────────────────────────────────────────────────
-- p_bill_id     the bill (mode 1); NULL = p_bill_data is issued as a new bill first (mode 2, DEPOSIT only)
-- p_tenders     money taken, in order: [{method, amount, reference, account?}]
CREATE OR REPLACE FUNCTION public.bill_receipt_issue(
    p_bill_id uuid,
    p_bill_data jsonb,
    p_kind text,
    p_tenders jsonb,
    p_document_date date,
    p_received_on date,
    p_signature text,
    p_snapshot jsonb,
    p_idempotency_key text,
    p_pin_token uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_idem      record;
    v_today     date := public._local_date(now());
    v_tender    record;
    v_total     numeric(14,2) := 0;
    v_bill_id   uuid := p_bill_id;
    v_bill      public.bills%ROWTYPE;
    v_issued    jsonb;
    v_raise     numeric(14,2) := 0;
    v_alloc_id  uuid;
    v_receipt   jsonb;
    v_receipt_id uuid;
    v_doc_no    text;
    v_doc       public.bill_receipt_documents%ROWTYPE;
    v_dep_tenders jsonb;
    v_corr      uuid := gen_random_uuid();
    v_doc_day   date := COALESCE(p_document_date, public._local_date(now()));
    v_money_day date := COALESCE(p_received_on, public._local_date(now()));
BEGIN
    PERFORM public._require_menu('pos', 'bills');
    SELECT * INTO v_idem FROM public._idempotency_begin('bill_receipt_issue', p_idempotency_key,
        md5(jsonb_build_object('b', p_bill_id, 'd', COALESCE(p_bill_data, '{}'::jsonb) - 'override_reason', 'k', p_kind,
                               't', p_tenders, 'dd', p_document_date, 'rd', p_received_on,
                               's', md5(COALESCE(p_signature, '')), 'n', p_snapshot)::text));
    IF v_idem.replay IS NOT NULL THEN
        RETURN v_idem.replay;
    END IF;

    IF p_kind IS NULL OR p_kind NOT IN ('DEPOSIT', 'PAYMENT') THEN
        RAISE EXCEPTION 'RECEIPT_KIND_INVALID' USING ERRCODE = '22023';
    END IF;
    IF v_doc_day > v_today OR v_money_day > v_today THEN
        RAISE EXCEPTION 'PAYMENT_DATE_IN_FUTURE' USING ERRCODE = '22023';
    END IF;
    IF COALESCE(CASE WHEN jsonb_typeof(p_tenders) = 'array' THEN jsonb_array_length(p_tenders) END, 0) = 0 THEN
        RAISE EXCEPTION 'TENDERS_REQUIRED' USING ERRCODE = '22023';
    END IF;
    FOR v_tender IN SELECT * FROM jsonb_to_recordset(p_tenders) AS x(method text, amount numeric) LOOP
        IF v_tender.amount IS NULL OR v_tender.amount <= 0 OR round(v_tender.amount, 2) <> v_tender.amount THEN
            RAISE EXCEPTION 'INVALID_AMOUNT' USING ERRCODE = '22023';
        END IF;
        IF v_tender.method NOT IN ('CASH', 'TRANSFER', 'CARD', 'QR', 'OTHER') THEN
            RAISE EXCEPTION 'INVALID_METHOD: %', v_tender.method USING ERRCODE = '22023';
        END IF;
        v_total := v_total + v_tender.amount;
    END LOOP;
    IF p_snapshot IS NOT NULL AND jsonb_typeof(p_snapshot) <> 'object' THEN
        RAISE EXCEPTION 'RECEIPT_SNAPSHOT_INVALID' USING ERRCODE = '22023';
    END IF;

    -- Mode 2: the new bill is issued first (stock and number as at the POS); its deposit is the money taken now.
    IF v_bill_id IS NULL THEN
        IF p_kind <> 'DEPOSIT' THEN
            RAISE EXCEPTION 'RECEIPT_NEEDS_BILL' USING ERRCODE = '22023';
        END IF;
        IF p_bill_data IS NULL OR jsonb_typeof(p_bill_data) <> 'object' THEN
            RAISE EXCEPTION 'RECEIPT_BILL_DATA_REQUIRED' USING ERRCODE = '22023';
        END IF;
        v_issued := public.bill_issue(p_bill_data || jsonb_build_object('deposit_amount', v_total),
                                      p_idempotency_key || ':bill', NULL, false, true, v_doc_day, p_pin_token);
        v_bill_id := (v_issued -> 'bill' ->> 'id')::uuid;
    END IF;

    SELECT * INTO v_bill FROM public.bills WHERE id = v_bill_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'BILL_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    IF v_bill.status NOT IN ('CONFIRMED', 'ACTIVE') THEN
        RAISE EXCEPTION 'BILL_NOT_PAYABLE: %', v_bill.status USING ERRCODE = '23514';
    END IF;
    PERFORM public._bill_recalculate(v_bill_id);
    SELECT * INTO v_bill FROM public.bills WHERE id = v_bill_id;

    IF p_kind = 'DEPOSIT' THEN
        -- More than the deposit still owed: the bill's deposit is raised by the difference.
        v_raise := greatest(0, v_total - v_bill.deposit_unpaid);
        UPDATE public.bills
           SET deposit_amount = deposit_amount + v_raise,
               deposit_unpaid = deposit_unpaid + v_raise - v_total
         WHERE id = v_bill_id;
        SELECT COALESCE(jsonb_agg(jsonb_build_object('method', s.method, 'amount', s.amount) ORDER BY s.ord), '[]'::jsonb)
          INTO v_dep_tenders
          FROM (SELECT t ->> 'method' AS method, sum((t ->> 'amount')::numeric) AS amount, min(x.n) AS ord
                  FROM jsonb_array_elements(p_tenders) WITH ORDINALITY AS x(t, n)
                 GROUP BY t ->> 'method') s;
        INSERT INTO public.bill_payment_allocations (bill_id, receipt_id, total_amount, deposit_amount, tenders,
                                                     deposit_tenders, received_on)
        VALUES (v_bill_id, NULL, v_total, v_total, p_tenders, v_dep_tenders, v_money_day)
        RETURNING id INTO v_alloc_id;
        PERFORM public._bill_settle(v_bill_id);
        UPDATE public.bill_payment_allocations
           SET outstanding_after = greatest(0, (SELECT b.balance_due FROM public.bills b WHERE b.id = v_bill_id))
         WHERE id = v_alloc_id;
        v_doc_no := public._next_document_no_at('DEPOSIT_RECEIPT', (v_doc_day::text || ' 12:00')::timestamp
                                                AT TIME ZONE COALESCE((SELECT s.timezone FROM public.store_settings s WHERE s.singleton), 'Asia/Bangkok'));
    ELSE
        IF v_bill.balance_due <= 0 THEN
            RAISE EXCEPTION 'NOTHING_OWED' USING ERRCODE = '23514';
        END IF;
        v_receipt := public.payment_receive(v_bill_id, p_tenders, p_idempotency_key || ':pay', v_money_day);
        v_receipt_id := NULLIF(v_receipt ->> 'receipt_id', '')::uuid;
        SELECT a.id INTO v_alloc_id FROM public.bill_payment_allocations a
         WHERE a.bill_id = v_bill_id AND a.created_at = now() AND a.voided_at IS NULL
         ORDER BY a.id DESC LIMIT 1;
        v_doc_no := COALESCE(NULLIF(v_receipt ->> 'receipt_no', ''),
                             public._next_document_no_at('RECEIPT', (v_doc_day::text || ' 12:00')::timestamp
                                 AT TIME ZONE COALESCE((SELECT s.timezone FROM public.store_settings s WHERE s.singleton), 'Asia/Bangkok')));
    END IF;

    INSERT INTO public.bill_receipt_documents (doc_no, kind, bill_id, allocation_id, receipt_id, amount, deposit_raised,
                                               tenders, document_date, received_on, signature, snapshot)
    VALUES (v_doc_no, p_kind, v_bill_id, v_alloc_id, v_receipt_id, v_total, v_raise, p_tenders, v_doc_day, v_money_day,
            NULLIF(p_signature, ''), COALESCE(p_snapshot, '{}'::jsonb))
    RETURNING * INTO v_doc;

    PERFORM public._audit('BILL_RECEIPT_ISSUE', 'BILL', v_bill_id, NULL,
                          jsonb_build_object('doc_no', v_doc_no, 'kind', p_kind, 'amount', v_total,
                                             'deposit_raised', v_raise, 'document_date', v_doc_day, 'received_on', v_money_day,
                                             'new_bill', p_bill_id IS NULL),
                          NULL, v_corr, false, v_total, NULL,
                          (SELECT string_agg(DISTINCT x.method, ',') FROM jsonb_to_recordset(p_tenders) AS x(method text)));

    RETURN public._idempotency_finish(v_idem.key_id, jsonb_build_object(
        'document', to_jsonb(v_doc) - 'signature',
        'bill', (SELECT to_jsonb(b) FROM public.bills b WHERE b.id = v_bill_id)));
END;
$function$;
REVOKE ALL ON FUNCTION public.bill_receipt_issue(uuid, jsonb, text, jsonb, date, date, text, jsonb, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_receipt_issue(uuid, jsonb, text, jsonb, date, date, text, jsonb, text, uuid) TO authenticated;

-- ── void ────────────────────────────────────────────────────────────────────
-- The money of the document goes back as it was: a deposit is owed again (a raised deposit is taken off the bill),
-- a part payment's payments are voided. Refused when the deposit was already used or given back.
CREATE OR REPLACE FUNCTION public.bill_receipt_void(p_document_id uuid, p_reason text, p_pin_token uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_doc     public.bill_receipt_documents%ROWTYPE;
    v_bill    public.bills%ROWTYPE;
    v_reason  text := NULLIF(btrim(COALESCE(p_reason, '')), '');
    v_dep     numeric(14,2) := 0;
    v_paid    numeric(14,2) := 0;
    v_refunds numeric(14,2);
    v_corr    uuid := gen_random_uuid();
BEGIN
    PERFORM public._require_menu('bills', 'finance');
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'REASON_REQUIRED' USING ERRCODE = '22023';
    END IF;
    PERFORM public._require_pin(p_pin_token, 'PAYMENT_VOID');
    SELECT * INTO v_doc FROM public.bill_receipt_documents WHERE id = p_document_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'DOCUMENT_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO v_bill FROM public.bills WHERE id = v_doc.bill_id FOR UPDATE;
    SELECT * INTO v_doc FROM public.bill_receipt_documents WHERE id = p_document_id FOR UPDATE;
    IF v_doc.status <> 'ACTIVE' THEN
        RAISE EXCEPTION 'DOCUMENT_ALREADY_VOIDED' USING ERRCODE = '23514';
    END IF;

    IF v_doc.allocation_id IS NOT NULL THEN
        SELECT a.deposit_amount INTO v_dep FROM public.bill_payment_allocations a
         WHERE a.id = v_doc.allocation_id AND a.voided_at IS NULL;
        v_dep := COALESCE(v_dep, 0);
    END IF;
    IF v_dep > 0 AND v_bill.deposit_amount - v_bill.deposit_unpaid < v_dep THEN
        RAISE EXCEPTION 'DEPOSIT_ALREADY_USED: deposit held %', v_bill.deposit_amount - v_bill.deposit_unpaid
            USING ERRCODE = '23514';
    END IF;

    IF v_doc.receipt_id IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM public.refunds r JOIN public.payments p ON p.id = r.payment_id
                    WHERE p.receipt_id = v_doc.receipt_id AND r.status = 'PAID') THEN
            RAISE EXCEPTION 'PAYMENT_HAS_REFUNDS' USING ERRCODE = '23514';
        END IF;
        SELECT COALESCE(sum(amount), 0) INTO v_paid FROM public.payments
         WHERE receipt_id = v_doc.receipt_id AND status = 'COMPLETED';
        SELECT COALESCE(sum(amount), 0) INTO v_refunds FROM public.refunds WHERE bill_id = v_doc.bill_id AND status = 'PAID';
        IF v_bill.paid_amount - v_paid < v_refunds THEN
            RAISE EXCEPTION 'VOID_WOULD_LEAVE_REFUNDS_UNCOVERED' USING ERRCODE = '23514';
        END IF;
        UPDATE public.payments SET status = 'VOIDED', voided_at = now(), voided_by = auth.uid(), void_reason = v_reason
         WHERE receipt_id = v_doc.receipt_id AND status = 'COMPLETED';
    END IF;

    IF v_doc.allocation_id IS NOT NULL THEN
        UPDATE public.bill_payment_allocations SET voided_at = now() WHERE id = v_doc.allocation_id AND voided_at IS NULL;
    END IF;
    IF v_dep > 0 OR v_doc.deposit_raised > 0 THEN
        UPDATE public.bills
           SET deposit_amount = deposit_amount - v_doc.deposit_raised,
               deposit_unpaid = greatest(0, least(deposit_amount - v_doc.deposit_raised,
                                                  deposit_unpaid + v_dep - v_doc.deposit_raised))
         WHERE id = v_doc.bill_id;
    END IF;

    UPDATE public.bill_receipt_documents
       SET status = 'VOIDED', void_reason = v_reason, voided_at = now(), voided_by = auth.uid()
     WHERE id = p_document_id
    RETURNING * INTO v_doc;
    PERFORM public._bill_settle(v_doc.bill_id);
    PERFORM public._audit('BILL_RECEIPT_VOID', 'BILL', v_doc.bill_id,
                          jsonb_build_object('doc_no', v_doc.doc_no, 'status', 'ACTIVE'),
                          jsonb_build_object('doc_no', v_doc.doc_no, 'status', 'VOIDED', 'deposit_owed_again', v_dep,
                                             'payments_voided', v_paid, 'deposit_taken_off', v_doc.deposit_raised),
                          v_reason, v_corr, true, v_doc.amount, NULL, v_doc.kind);
    RETURN jsonb_build_object('document', to_jsonb(v_doc) - 'signature',
                              'bill', (SELECT to_jsonb(b) FROM public.bills b WHERE b.id = v_doc.bill_id));
END;
$function$;
REVOKE ALL ON FUNCTION public.bill_receipt_void(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_receipt_void(uuid, text, uuid) TO authenticated;
