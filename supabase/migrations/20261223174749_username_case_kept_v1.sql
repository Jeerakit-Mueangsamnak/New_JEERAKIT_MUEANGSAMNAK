-- Username keeps its letter case (owner 2026-12-24: a new user name starts with a capital A-Z,
-- 8-20 characters of A-Z a-z 0-9 - _ .; the format is checked in features/auth/services/credential-policy.ts).
-- Uniqueness and sign-in stay case-insensitive through username_key = lower(username).
-- Existing user names are all lower case already, so nothing is renamed and every member still signs in.

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_username_check;
ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_username_check CHECK (username <> '' AND username = btrim(username));

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS username_key text GENERATED ALWAYS AS (lower(username)) STORED;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_key_uidx ON public.profiles (username_key);
-- The case-insensitive index above also keeps plain user names unique
DROP INDEX IF EXISTS public.profiles_username_uidx;

-- Signup trigger: same as before, but the user name is no longer lower-cased
CREATE OR REPLACE FUNCTION public.handle_new_auth_user_profile()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_first_name    text := COALESCE(NEW.raw_user_meta_data ->> 'first_name', '');
    v_last_name     text := COALESCE(NEW.raw_user_meta_data ->> 'last_name', '');
    v_username      text;
    v_display_name  text;
BEGIN
    v_username := btrim(COALESCE(
        NULLIF(btrim(NEW.raw_user_meta_data ->> 'username'), ''),
        split_part(NEW.email, '@', 1)));
    v_username := ltrim(v_username, '@');
    v_display_name := COALESCE(
        NULLIF(btrim(NEW.raw_user_meta_data ->> 'display_name'), ''),
        NULLIF(btrim(v_first_name || ' ' || v_last_name), ''),
        v_username);

    INSERT INTO public.profiles (id, email, username, first_name, last_name, display_name, avatar_url, role, status)
    VALUES (NEW.id, NEW.email, v_username, v_first_name, v_last_name, v_display_name,
            NEW.raw_user_meta_data ->> 'avatar_url', 'USER', 'PENDING');
    RETURN NEW;
END;
$$;

-- First OWNER bootstrap: find the member case-insensitively
CREATE OR REPLACE FUNCTION public.bootstrap_owner(p_username text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
BEGIN
    IF auth.uid() IS NOT NULL THEN
        RAISE EXCEPTION 'FORBIDDEN: bootstrap_owner is for service_role only' USING ERRCODE = '42501';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('pos.owner_membership'));
    IF EXISTS (SELECT 1 FROM public.profiles WHERE role = 'OWNER') THEN
        RAISE EXCEPTION 'OWNER_ALREADY_EXISTS' USING ERRCODE = '42501';
    END IF;

    SELECT id INTO v_user_id FROM public.profiles
     WHERE username_key = lower(ltrim(btrim(p_username), '@')) FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'MEMBER_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    DELETE FROM public.user_menu_access WHERE user_id = v_user_id;
    UPDATE public.profiles
       SET role = 'OWNER', status = 'ACTIVE', status_changed_at = now(), status_changed_by = NULL
     WHERE id = v_user_id;

    PERFORM public._audit('OWNER_BOOTSTRAP', 'MEMBER', v_user_id, NULL,
                          jsonb_build_object('role', 'OWNER', 'status', 'ACTIVE'), 'Initial OWNER bootstrap', NULL);
    RETURN v_user_id;
END;
$$;
