-- ใบเสร็จรับเงินมัดจำ ของเงินที่รับไว้แล้ว (owner 2026-12-24).
-- A payment that was cut into the deposit (ค่าขนส่ง → มัดจำ → ค่าเช่า, e.g. at the POS payment page) can be given its
-- own ใบเสร็จรับเงินมัดจำ when its papers are printed: the document takes the next deposit receipt number and keeps
-- the paper, but takes no money; the money is the payment's deposit part as it was recorded.
-- One live deposit receipt per payment: printing again returns the same document.
-- Voiding such a document voids only the paper; the payment and the bill's deposit stay as they are.
-- A payment voided in any way (ยกเลิกใบเสร็จ, payment void, bill void) takes its printed deposit receipt with it.

ALTER TABLE public.bill_receipt_documents
    ADD COLUMN from_payment boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.bill_receipt_documents.from_payment IS
    'true = a ใบเสร็จรับเงินมัดจำ printed for money already received (no money of its own); voiding it voids the paper only.';

CREATE UNIQUE INDEX bill_receipt_documents_one_deposit_per_payment
    ON public.bill_receipt_documents (allocation_id)
    WHERE status = 'ACTIVE' AND kind = 'DEPOSIT' AND allocation_id IS NOT NULL;

-- ── issue for a payment already received ─────────────────────────────────────
-- p_allocation_id  the payment (bill_payment_allocations) whose deposit part the receipt is for
-- p_snapshot       what the paper prints (customer, goods), as for bill_receipt_issue
CREATE OR REPLACE FUNCTION public.bill_receipt_issue_from_payment(p_allocation_id uuid, p_snapshot jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_alloc   public.bill_payment_allocations%ROWTYPE;
    v_bill    public.bills%ROWTYPE;
    v_doc     public.bill_receipt_documents%ROWTYPE;
    v_doc_day date := public._local_date(now());
    v_tenders jsonb;
    v_doc_no  text;
BEGIN
    PERFORM public._require_menu('pos', 'bills');
    IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object' THEN
        RAISE EXCEPTION 'RECEIPT_SNAPSHOT_INVALID' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_alloc FROM public.bill_payment_allocations WHERE id = p_allocation_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'PAYMENT_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO v_bill FROM public.bills WHERE id = v_alloc.bill_id FOR UPDATE;
    SELECT * INTO v_alloc FROM public.bill_payment_allocations WHERE id = p_allocation_id FOR UPDATE;
    IF v_alloc.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'PAYMENT_VOIDED' USING ERRCODE = '23514';
    END IF;
    IF COALESCE(v_alloc.deposit_amount, 0) <= 0 THEN
        RAISE EXCEPTION 'PAYMENT_HAS_NO_DEPOSIT' USING ERRCODE = '23514';
    END IF;
    IF v_bill.status IN ('VOID', 'CANCELLED') THEN
        RAISE EXCEPTION 'BILL_NOT_PAYABLE: %', v_bill.status USING ERRCODE = '23514';
    END IF;

    -- Printed before: the same document (its number and paper) again.
    SELECT * INTO v_doc FROM public.bill_receipt_documents
     WHERE allocation_id = p_allocation_id AND kind = 'DEPOSIT' AND status = 'ACTIVE';
    IF FOUND THEN
        RETURN jsonb_build_object('document', to_jsonb(v_doc) - 'signature');
    END IF;

    -- The methods of the deposit part (older payments kept only the payment's methods).
    v_tenders := CASE WHEN jsonb_array_length(COALESCE(v_alloc.deposit_tenders, '[]'::jsonb)) > 0
                      THEN v_alloc.deposit_tenders
                      ELSE COALESCE(v_alloc.tenders, '[]'::jsonb) END;
    v_doc_no := public._next_document_no_at('DEPOSIT_RECEIPT', (v_doc_day::text || ' 12:00')::timestamp
                                            AT TIME ZONE COALESCE((SELECT s.timezone FROM public.store_settings s WHERE s.singleton), 'Asia/Bangkok'));

    INSERT INTO public.bill_receipt_documents (doc_no, kind, bill_id, allocation_id, receipt_id, amount, deposit_raised,
                                               tenders, document_date, received_on, signature, snapshot, from_payment)
    VALUES (v_doc_no, 'DEPOSIT', v_bill.id, v_alloc.id, NULL, v_alloc.deposit_amount, 0,
            v_tenders, v_doc_day, v_alloc.received_on, NULL, p_snapshot, true)
    RETURNING * INTO v_doc;

    PERFORM public._audit('BILL_RECEIPT_ISSUE', 'BILL', v_bill.id, NULL,
                          jsonb_build_object('doc_no', v_doc_no, 'kind', 'DEPOSIT', 'amount', v_doc.amount,
                                             'from_payment', true, 'allocation_id', v_alloc.id,
                                             'document_date', v_doc_day, 'received_on', v_alloc.received_on),
                          NULL, gen_random_uuid(), false, v_doc.amount, NULL,
                          (SELECT string_agg(DISTINCT x.method, ',') FROM jsonb_to_recordset(v_tenders) AS x(method text)));

    RETURN jsonb_build_object('document', to_jsonb(v_doc) - 'signature');
END;
$function$;
REVOKE ALL ON FUNCTION public.bill_receipt_issue_from_payment(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_receipt_issue_from_payment(uuid, jsonb) TO authenticated;

-- ── void: a document of money already received voids its paper only ──────────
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

    IF v_doc.from_payment THEN
        UPDATE public.bill_receipt_documents
           SET status = 'VOIDED', void_reason = v_reason, voided_at = now(), voided_by = auth.uid()
         WHERE id = p_document_id
        RETURNING * INTO v_doc;
        PERFORM public._audit('BILL_RECEIPT_VOID', 'BILL', v_doc.bill_id,
                              jsonb_build_object('doc_no', v_doc.doc_no, 'status', 'ACTIVE'),
                              jsonb_build_object('doc_no', v_doc.doc_no, 'status', 'VOIDED', 'from_payment', true),
                              v_reason, v_corr, true, v_doc.amount, NULL, v_doc.kind);
        RETURN jsonb_build_object('document', to_jsonb(v_doc) - 'signature',
                                  'bill', (SELECT to_jsonb(b) FROM public.bills b WHERE b.id = v_doc.bill_id));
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

-- ── a voided payment takes its printed deposit receipt with it ───────────────
CREATE OR REPLACE FUNCTION public._deposit_receipt_follow_payment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
    UPDATE public.bill_receipt_documents
       SET status = 'VOIDED',
           void_reason = 'การรับเงินนี้ถูกยกเลิก',
           voided_at = now(),
           voided_by = auth.uid()
     WHERE allocation_id = NEW.id AND from_payment AND status = 'ACTIVE';
    RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._deposit_receipt_follow_payment() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER bill_payment_allocations_deposit_receipt_follow
    AFTER UPDATE OF voided_at ON public.bill_payment_allocations
    FOR EACH ROW
    WHEN (NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL)
    EXECUTE FUNCTION public._deposit_receipt_follow_payment();
