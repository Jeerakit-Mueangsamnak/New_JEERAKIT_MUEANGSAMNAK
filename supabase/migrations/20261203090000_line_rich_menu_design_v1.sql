-- ตั้งค่า LINE › เมนู LINE (owner 2026-12-03): each cell of a chat menu may get its own text and its own picture.
--   line_rich_menu_designs: per menu kind, the cells in grid order ({ label, image }) and the whole menu picture drawn
--   from them in the browser (same look as the built-in pictures). No row = the built-in menu (as before).
--   Pictures live in the public bucket shop-images under richmenu/<sha256>.<ext> (uploaded by the OWNER only); the
--   database keeps only their addresses. Publishing (เผยแพร่) sends the drawn picture and the cell texts to LINE.
-- Run after 20261202160000. No existing row is changed.
BEGIN;

CREATE TABLE IF NOT EXISTS public.line_rich_menu_designs (
    kind       text PRIMARY KEY,
    cells      jsonb NOT NULL,
    image_url  text NOT NULL,
    updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT line_rich_menu_designs_kind_check CHECK (kind IN ('GENERAL', 'CUSTOMER', 'STAFF', 'OWNER')),
    CONSTRAINT line_rich_menu_designs_cells_check CHECK (jsonb_typeof(cells) = 'array' AND jsonb_array_length(cells) BETWEEN 1 AND 20)
);
ALTER TABLE public.line_rich_menu_designs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.line_rich_menu_designs FROM PUBLIC, anon, authenticated;

-- an address of a menu picture in this project's shop-images bucket (richmenu/<sha256>.<ext>)
CREATE OR REPLACE FUNCTION public._line_rich_menu_image_ok(p_url text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT COALESCE(p_url ~ '^https?://[^/?#]+/storage/v1/object/public/shop-images/richmenu/[0-9a-f]{64}\.(jpg|jpeg|png|webp)$', false);
$$;

-- OWNER: save one menu's cells and its drawn picture; p_cells NULL = back to the built-in menu
CREATE OR REPLACE FUNCTION public.line_rich_menu_design_save(p_kind text, p_cells jsonb, p_image_url text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_cell jsonb;
BEGIN
    PERFORM public._require_owner();
    IF p_kind NOT IN ('GENERAL', 'CUSTOMER', 'STAFF', 'OWNER') THEN
        RAISE EXCEPTION 'LINE_MENU_INVALID' USING ERRCODE = '22023';
    END IF;
    IF p_cells IS NULL THEN
        DELETE FROM public.line_rich_menu_designs WHERE kind = p_kind;
        PERFORM public._audit_line(auth.uid(), 'LINE_RICH_MENU_DESIGN_RESET', 'LINE_RICH_MENU', NULL, jsonb_build_object('kind', p_kind));
        RETURN jsonb_build_object('kind', p_kind, 'design', NULL);
    END IF;
    IF jsonb_typeof(p_cells) <> 'array' OR jsonb_array_length(p_cells) NOT BETWEEN 1 AND 20 OR NOT public._line_rich_menu_image_ok(p_image_url) THEN
        RAISE EXCEPTION 'LINE_MENU_INVALID' USING ERRCODE = '22023';
    END IF;
    FOR v_cell IN SELECT * FROM jsonb_array_elements(p_cells) LOOP
        IF jsonb_typeof(v_cell) <> 'object'
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_cell) k WHERE k NOT IN ('label', 'image'))
           OR jsonb_typeof(v_cell -> 'label') <> 'string' OR length(btrim(v_cell ->> 'label')) NOT BETWEEN 1 AND 40
           OR (v_cell ? 'image' AND jsonb_typeof(v_cell -> 'image') <> 'null' AND NOT public._line_rich_menu_image_ok(v_cell ->> 'image')) THEN
            RAISE EXCEPTION 'LINE_MENU_INVALID' USING ERRCODE = '22023';
        END IF;
    END LOOP;
    INSERT INTO public.line_rich_menu_designs (kind, cells, image_url, updated_by)
    VALUES (p_kind, p_cells, p_image_url, auth.uid())
    ON CONFLICT (kind) DO UPDATE SET cells = EXCLUDED.cells, image_url = EXCLUDED.image_url, updated_by = EXCLUDED.updated_by, updated_at = now();
    PERFORM public._audit_line(auth.uid(), 'LINE_RICH_MENU_DESIGN_SAVE', 'LINE_RICH_MENU', NULL,
                               jsonb_build_object('kind', p_kind, 'cells', jsonb_array_length(p_cells)));
    RETURN jsonb_build_object('kind', p_kind, 'design', jsonb_build_object('cells', p_cells, 'image_url', p_image_url));
END;
$$;

-- the owner's page: as 20261129100000 plus each menu's design (cells, picture, when it was saved)
CREATE OR REPLACE FUNCTION public.line_rich_menu_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    PERFORM public._require_owner();
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                   'kind', k.kind,
                   'published_at', m.published_at,
                   'people', (SELECT count(*) FROM public.line_contacts c WHERE c.followed AND public._line_rich_menu_kind(c) = k.kind),
                   'on_menu', (SELECT count(*) FROM public.line_contacts c WHERE c.followed AND c.rich_menu_kind = k.kind),
                   'design', (SELECT jsonb_build_object('cells', d.cells, 'image_url', d.image_url, 'updated_at', d.updated_at)
                                FROM public.line_rich_menu_designs d WHERE d.kind = k.kind)) ORDER BY k.ord)
          FROM (VALUES ('GENERAL', 1), ('CUSTOMER', 2), ('STAFF', 3), ('OWNER', 4)) AS k(kind, ord)
          LEFT JOIN public.line_rich_menus m ON m.kind = k.kind), '[]'::jsonb);
END;
$$;

-- the menu pictures: OWNER uploads into shop-images/richmenu/ (skipped where Storage does not exist, e.g. a test container)
DO $storage$
BEGIN
    IF to_regclass('storage.objects') IS NULL THEN
        RAISE NOTICE 'storage schema not present: richmenu upload policy skipped';
        RETURN;
    END IF;
    DROP POLICY IF EXISTS shop_images_richmenu_insert ON storage.objects;
    CREATE POLICY shop_images_richmenu_insert ON storage.objects
        FOR INSERT TO authenticated
        WITH CHECK (bucket_id = 'shop-images'
                    AND (storage.foldername(name))[1] = 'richmenu'
                    AND public.is_owner());
END;
$storage$;

REVOKE ALL ON FUNCTION public._line_rich_menu_image_ok(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.line_rich_menu_design_save(text, jsonb, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.line_rich_menu_design_save(text, jsonb, text) TO authenticated;
REVOKE ALL ON FUNCTION public.line_rich_menu_status() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.line_rich_menu_status() TO authenticated;

COMMIT;
