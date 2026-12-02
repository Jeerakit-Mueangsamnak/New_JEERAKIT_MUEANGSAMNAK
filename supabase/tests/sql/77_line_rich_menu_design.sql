-- Rule tests for supabase/migrations/20261203090000_line_rich_menu_design_v1.sql (owner 2026-12-03):
-- a text and a picture per cell of a chat menu; only the OWNER saves; pictures only from shop-images/richmenu/;
-- no design = the built-in menu; the owner's page shows each menu's design.
\set ON_ERROR_STOP 1

SELECT t.set('rmd_pic', 'https://proj.supabase.co/storage/v1/object/public/shop-images/richmenu/' || repeat('a', 64) || '.jpg');
SELECT t.set('rmd_cell', 'https://proj.supabase.co/storage/v1/object/public/shop-images/richmenu/' || repeat('b', 64) || '.png');

SELECT t.check('MENU-DESIGN', 'no design yet: the owner page says so for every menu',
    (SELECT bool_and(r -> 'design' = 'null'::jsonb OR NOT (r ? 'design') OR r ->> 'design' IS NULL)
       FROM jsonb_array_elements(t.ok('MENU-DESIGN', 'owner reads the menus', 'owner', $q$select public.line_rich_menu_status()$q$)) r));

SELECT t.err('MENU-DESIGN', 'a member cannot save a menu', 'cashier',
    format($q$select public.line_rich_menu_design_save('GENERAL', '[{"label":"สินค้า","image":null}]'::jsonb, %L)$q$, t.v('rmd_pic')), 'FORBIDDEN');
SELECT t.err('MENU-DESIGN', 'nobody signed out can save', 'owner',
    format($q$select public.line_rich_menu_design_save('GENERAL', '[{"label":"สินค้า","image":null}]'::jsonb, %L)$q$, t.v('rmd_pic')), 'permission denied', 'anon');
SELECT t.err('MENU-DESIGN', 'an unknown menu is refused', 'owner',
    format($q$select public.line_rich_menu_design_save('DRIVER', '[{"label":"สินค้า","image":null}]'::jsonb, %L)$q$, t.v('rmd_pic')), 'LINE_MENU_INVALID');
SELECT t.err('MENU-DESIGN', 'a picture from anywhere else is refused', 'owner',
    $q$select public.line_rich_menu_design_save('GENERAL', '[{"label":"สินค้า","image":null}]'::jsonb, 'https://evil.example/x.jpg')$q$, 'LINE_MENU_INVALID');
SELECT t.err('MENU-DESIGN', 'a cell picture from another folder is refused', 'owner',
    format($q$select public.line_rich_menu_design_save('GENERAL', jsonb_build_array(jsonb_build_object('label', 'สินค้า', 'image', %L)), %L)$q$,
           replace(t.v('rmd_cell'), '/richmenu/', '/forms/'), t.v('rmd_pic')), 'LINE_MENU_INVALID');
SELECT t.err('MENU-DESIGN', 'an empty text is refused', 'owner',
    format($q$select public.line_rich_menu_design_save('GENERAL', '[{"label":"   ","image":null}]'::jsonb, %L)$q$, t.v('rmd_pic')), 'LINE_MENU_INVALID');
SELECT t.err('MENU-DESIGN', 'a text over 40 characters is refused', 'owner',
    format($q$select public.line_rich_menu_design_save('GENERAL', jsonb_build_array(jsonb_build_object('label', repeat('ก', 41), 'image', null)), %L)$q$, t.v('rmd_pic')), 'LINE_MENU_INVALID');
SELECT t.err('MENU-DESIGN', 'an unknown cell field is refused', 'owner',
    format($q$select public.line_rich_menu_design_save('GENERAL', '[{"label":"สินค้า","image":null,"action":"x"}]'::jsonb, %L)$q$, t.v('rmd_pic')), 'LINE_MENU_INVALID');

SELECT t.ok('MENU-DESIGN', 'the owner saves the general menu: a text per cell, one with a picture', 'owner',
    format($q$select public.line_rich_menu_design_save('GENERAL', jsonb_build_array(
        jsonb_build_object('label', 'สินค้าของเรา', 'image', %L), jsonb_build_object('label', 'สอบถามราคา', 'image', null)), %L)$q$,
        t.v('rmd_cell'), t.v('rmd_pic')));
SELECT t.check('MENU-DESIGN', '... the owner page shows its cells and picture; the others stay built-in',
    (SELECT (r -> 'design' ->> 'image_url') = t.v('rmd_pic') AND jsonb_array_length(r -> 'design' -> 'cells') = 2
            AND (r -> 'design' -> 'cells' -> 0 ->> 'label') = 'สินค้าของเรา'
       FROM jsonb_array_elements(t.exec_as(t.u('owner'), 'authenticated', 'select public.line_rich_menu_status()')) r WHERE r ->> 'kind' = 'GENERAL')
    AND (SELECT r ->> 'design' IS NULL FROM jsonb_array_elements(t.exec_as(t.u('owner'), 'authenticated', 'select public.line_rich_menu_status()')) r WHERE r ->> 'kind' = 'CUSTOMER'));
SELECT t.ok('MENU-DESIGN', 'saving again replaces it (one per menu)', 'owner',
    format($q$select public.line_rich_menu_design_save('GENERAL', '[{"label":"ดูสินค้า","image":null}]'::jsonb, %L)$q$, t.v('rmd_pic')));
SELECT t.check('MENU-DESIGN', '... one row, the new cells',
    (SELECT count(*) = 1 AND bool_and(cells -> 0 ->> 'label' = 'ดูสินค้า') FROM public.line_rich_menu_designs WHERE kind = 'GENERAL'));
SELECT t.ok('MENU-DESIGN', 'back to the built-in menu', 'owner', $q$select public.line_rich_menu_design_save('GENERAL', NULL, NULL)$q$);
SELECT t.check('MENU-DESIGN', '... no design left, and both steps are in the audit trail',
    NOT EXISTS (SELECT 1 FROM public.line_rich_menu_designs WHERE kind = 'GENERAL')
    AND EXISTS (SELECT 1 FROM public.audit_logs WHERE action = 'LINE_RICH_MENU_DESIGN_SAVE')
    AND EXISTS (SELECT 1 FROM public.audit_logs WHERE action = 'LINE_RICH_MENU_DESIGN_RESET'));

SELECT t.check('MENU-DESIGN', 'grants: the table and the address check are internal; the save is for signed-in (OWNER checked inside)',
    NOT has_table_privilege('authenticated', 'public.line_rich_menu_designs', 'SELECT')
    AND NOT has_function_privilege('authenticated', 'public._line_rich_menu_image_ok(text)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'public._line_rich_menu_image_ok(text)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.line_rich_menu_design_save(text, jsonb, text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.line_rich_menu_design_save(text, jsonb, text)', 'EXECUTE'));
