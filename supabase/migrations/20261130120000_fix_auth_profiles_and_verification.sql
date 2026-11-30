-- ==============================================================================
-- Fix Registration Metadata Persistence, Trusted Domain Roles, & Verification Sync
-- ==============================================================================

-- 1. Update handle_new_user to persist register_number / staff_id from signup metadata,
-- apply active sso_trusted_domains securely on the database side, and sync email confirmation.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email_domain TEXT;
  v_auto_role TEXT;
  v_auto_approve BOOLEAN := false;
  v_role public.app_role := 'student';
  v_dept_raw TEXT;
  v_dept_id UUID := NULL;
BEGIN
  v_email_domain := lower(split_part(COALESCE(NEW.email, ''), '@', 2));

  IF v_email_domain <> '' THEN
    SELECT auto_role, COALESCE(auto_approve, false)
    INTO v_auto_role, v_auto_approve
    FROM public.sso_trusted_domains
    WHERE lower(domain) = v_email_domain
      AND is_active = true
    LIMIT 1;

    IF v_auto_role IN ('admin', 'staff', 'technician', 'student') THEN
      v_role := v_auto_role::public.app_role;
    END IF;
  END IF;

  INSERT INTO public.profiles (
    id,
    email,
    full_name,
    phone,
    address,
    college_name,
    register_number,
    staff_id,
    is_verified,
    is_active
  )
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''), 'User'),
    NULLIF(trim(NEW.raw_user_meta_data->>'phone'), ''),
    NULLIF(trim(NEW.raw_user_meta_data->>'address'), ''),
    NULLIF(trim(NEW.raw_user_meta_data->>'college_name'), ''),
    CASE WHEN v_role = 'student' THEN NULLIF(trim(NEW.raw_user_meta_data->>'register_number'), '') ELSE NULL END,
    CASE WHEN v_role <> 'student' THEN NULLIF(trim(NEW.raw_user_meta_data->>'staff_id'), '') ELSE NULL END,
    COALESCE(NEW.email_confirmed_at IS NOT NULL, false) OR v_auto_approve,
    true
  )
  ON CONFLICT (id) DO UPDATE SET
    register_number = COALESCE(EXCLUDED.register_number, public.profiles.register_number),
    staff_id = COALESCE(EXCLUDED.staff_id, public.profiles.staff_id),
    college_name = COALESCE(EXCLUDED.college_name, public.profiles.college_name),
    phone = COALESCE(EXCLUDED.phone, public.profiles.phone),
    is_verified = public.profiles.is_verified OR EXCLUDED.is_verified;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, v_role)
  ON CONFLICT (user_id) DO NOTHING;

  v_dept_raw := NULLIF(trim(NEW.raw_user_meta_data->>'department_id'), '');
  IF v_dept_raw IS NOT NULL AND v_dept_raw <> 'none' THEN
    BEGIN
      v_dept_id := v_dept_raw::UUID;
      INSERT INTO public.user_departments (user_id, department_id)
      VALUES (NEW.id, v_dept_id)
      ON CONFLICT DO NOTHING;
    EXCEPTION WHEN invalid_text_representation THEN
      -- Ignore malformed department_id metadata cleanly
      NULL;
    END;
  END IF;

  RETURN NEW;
END;
$$;

-- 2. Automatically mark profiles.is_verified = true when Supabase confirms auth.users.email_confirmed_at
CREATE OR REPLACE FUNCTION public.sync_auth_email_confirmation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.email_confirmed_at IS NOT NULL AND (OLD.email_confirmed_at IS NULL OR OLD.email_confirmed_at IS DISTINCT FROM NEW.email_confirmed_at) THEN
    UPDATE public.profiles
    SET is_verified = true
    WHERE id = NEW.id
      AND is_verified = false;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_email_confirmed ON auth.users;
CREATE TRIGGER on_auth_user_email_confirmed
  AFTER UPDATE OF email_confirmed_at ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_auth_email_confirmation();

-- 3. Update verify_otp RPC so verifying the 6-digit OTP also marks profiles.is_verified = true safely
CREATE OR REPLACE FUNCTION public.verify_otp(
  p_email TEXT,
  p_otp TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_valid BOOLEAN;
BEGIN
  IF p_email IS NULL OR p_otp IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.otp_verifications
  SET verified = true
  WHERE lower(email) = lower(trim(p_email))
    AND otp = trim(p_otp)
    AND verified = false
    AND expires_at > NOW();

  v_valid := FOUND;

  IF v_valid THEN
    UPDATE public.profiles
    SET is_verified = true
    WHERE lower(email) = lower(trim(p_email));
  END IF;

  RETURN v_valid;
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_otp(TEXT, TEXT) TO anon, authenticated;

-- 4. RPC allowing an authenticated user whose auth.users.email_confirmed_at IS NOT NULL to sync is_verified
CREATE OR REPLACE FUNCTION public.sync_my_email_verification()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_confirmed BOOLEAN := false;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  SELECT (email_confirmed_at IS NOT NULL)
  INTO v_confirmed
  FROM auth.users
  WHERE id = v_uid;

  IF COALESCE(v_confirmed, false) THEN
    UPDATE public.profiles
    SET is_verified = true
    WHERE id = v_uid
      AND is_verified = false;
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sync_my_email_verification() TO authenticated;

-- 5. Clean up any existing student profiles that inherited a placeholder staff_id
UPDATE public.profiles p
SET staff_id = NULL
FROM public.user_roles ur
WHERE ur.user_id = p.id
  AND ur.role = 'student'
  AND p.staff_id IS NOT NULL;

-- 6. Storage bucket 'return-images' for student return photo verification (safe MIME & size limits)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'return-images',
  'return-images',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS "Public can view return images" ON storage.objects;
CREATE POLICY "Public can view return images"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'return-images');

DROP POLICY IF EXISTS "Authenticated users can upload return images" ON storage.objects;
CREATE POLICY "Authenticated users can upload return images"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'return-images');

DROP POLICY IF EXISTS "Staff can delete return images" ON storage.objects;
CREATE POLICY "Staff can delete return images"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'return-images'
    AND (owner = (SELECT auth.uid()) OR public.is_admin_or_staff((SELECT auth.uid())))
  );
