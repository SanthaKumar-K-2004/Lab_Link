-- ==============================================================================
-- LabLink Security Hardening Migration
-- Date: 2026-12-01
-- 1. Drop residual kiosk_checkout / kiosk_return RPCs (closes bypass & removes Kiosk layer)
-- 2. Lock down create_otp to server-side / service_role only (closes client-chosen OTP forgery)
-- 3. Harden verify_otp with brute-force attempt tracking & lockout (max 5 failed tries)
-- 4. Add institutional buyer & server-relay fields to tally_config
-- ==============================================================================

-- 1. Remove residual Kiosk RPCs completely
REVOKE ALL ON FUNCTION public.kiosk_checkout(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kiosk_return(UUID) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.kiosk_checkout(UUID, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.kiosk_return(UUID);

-- 2. Track OTP verification attempts & lock create_otp away from anon/client spoofing
ALTER TABLE public.otp_verifications
  ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'create_otp'
  ) THEN
    REVOKE ALL ON FUNCTION public.create_otp(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.create_otp(TEXT, TEXT) TO service_role;
  END IF;
EXCEPTION WHEN undefined_function THEN
  NULL;
END $$;

-- 3. Brute-force resistant OTP verification (max 5 wrong guesses before locking OTP row)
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
  v_record RECORD;
  v_clean_email TEXT;
  v_clean_otp TEXT;
BEGIN
  IF p_email IS NULL OR p_otp IS NULL THEN
    RETURN false;
  END IF;

  v_clean_email := lower(trim(p_email));
  v_clean_otp := trim(p_otp);

  IF v_clean_email = '' OR v_clean_otp = '' THEN
    RETURN false;
  END IF;

  SELECT id, otp, attempt_count
  INTO v_record
  FROM public.otp_verifications
  WHERE lower(trim(email)) = v_clean_email
    AND verified = false
    AND expires_at > NOW()
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Lock out OTP row if max attempts reached
  IF COALESCE(v_record.attempt_count, 0) >= 5 THEN
    UPDATE public.otp_verifications
    SET verified = true
    WHERE id = v_record.id;
    RETURN false;
  END IF;

  IF v_record.otp <> v_clean_otp THEN
    UPDATE public.otp_verifications
    SET attempt_count = COALESCE(attempt_count, 0) + 1,
        verified = CASE WHEN COALESCE(attempt_count, 0) + 1 >= 5 THEN true ELSE false END
    WHERE id = v_record.id;
    RETURN false;
  END IF;

  UPDATE public.otp_verifications
  SET verified = true
  WHERE id = v_record.id;

  UPDATE public.profiles
  SET is_verified = true
  WHERE lower(trim(email)) = v_clean_email;

  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_otp(TEXT, TEXT) TO anon, authenticated;

-- 4. Institutional Buyer & Relay configuration fields on tally_config
ALTER TABLE public.tally_config
  ADD COLUMN IF NOT EXISTS buyer_gstin TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS buyer_address TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS buyer_state TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS buyer_pincode TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS use_edge_relay BOOLEAN NOT NULL DEFAULT true;
