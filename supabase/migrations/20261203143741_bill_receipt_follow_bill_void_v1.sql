-- รับมัดจำ (owner 2026-12-03): a bill that is voided or cancelled takes its receipt documents with it.
-- bill_void already undoes their money (every allocation and payment of the bill); here the documents themselves
-- are marked VOIDED with the bill's reason, so the bill's documents never show a live receipt of a dead bill.
CREATE OR REPLACE FUNCTION public._bill_receipts_follow_bill()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
    UPDATE public.bill_receipt_documents
       SET status = 'VOIDED',
           void_reason = COALESCE(NULLIF(btrim(CASE WHEN NEW.status = 'VOID' THEN NEW.void_reason ELSE NEW.cancel_reason END), ''),
                                  CASE WHEN NEW.status = 'VOID' THEN 'บิลถูกยกเลิก (Void)' ELSE 'บิลถูกยกเลิก' END),
           voided_at = now(),
           voided_by = auth.uid()
     WHERE bill_id = NEW.id AND status = 'ACTIVE';
    RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public._bill_receipts_follow_bill() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER bills_receipts_follow_bill
    AFTER UPDATE OF status ON public.bills
    FOR EACH ROW
    WHEN (NEW.status IN ('VOID', 'CANCELLED') AND OLD.status IS DISTINCT FROM NEW.status)
    EXECUTE FUNCTION public._bill_receipts_follow_bill();
