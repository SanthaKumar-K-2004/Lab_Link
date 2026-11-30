import { useState, useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Mail,
  Lock,
  User,
  Building2,
  Phone,
  Eye,
  EyeOff,
  Hash,
  ArrowRight,
  Loader2,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
  QrCode,
  ClipboardCheck,
  Layers,
  ArrowLeft,
  Compass,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { emitSync, subscribeSync } from "@/lib/realtimeSync";
import Iridescence from "@/components/Iridescence";
import { z } from "zod";
import { motion, AnimatePresence } from "framer-motion";

type AuthMode = "login" | "register" | "verify" | "forgot_password" | "reset_password";

// Validation schemas
const emailSchema = z.string().email("Please enter a valid email address");
const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
  .regex(/[a-z]/, "Password must contain at least one lowercase letter")
  .regex(/[0-9]/, "Password must contain at least one number")
  .regex(
    /[^A-Za-z0-9]/,
    "Password must contain at least one special character",
  );

interface Department {
  id: string;
  name: string;
}

export default function Auth() {
  const [mode, setMode] = useState<AuthMode>("login");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [otp, setOtp] = useState("");
  const [pendingEmail, setPendingEmail] = useState("");
  const [otpSending, setOtpSending] = useState(false);
  const [checkingConfirmation, setCheckingConfirmation] = useState(false);
  const [linkStatusBanner, setLinkStatusBanner] = useState<{
    type: "success" | "warning" | "info";
    message: string;
  } | null>(null);
  const [resetPasswords, setResetPasswords] = useState({ password: "", confirm: "" });
  const otpInputsRef = useRef<Array<HTMLInputElement | null>>([]);
  const callbackHandledRef = useRef(false);
  const { toast } = useToast();
  const navigate = useNavigate();
  const { user, loading } = useAuth();

  const [formData, setFormData] = useState({
    email: "",
    password: "",
    confirmPassword: "",
    fullName: "",
    registerNumber: "",
    department: "",
    phone: "",
    collegeName: "",
    address: "",
  });

  const [forgotPasswordEmail, setForgotPasswordEmail] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Fetch departments for registration
  useEffect(() => {
    const fetchDepartments = async () => {
      const { data } = await supabase
        .from("departments")
        .select("id, name")
        .eq("is_active", true);

      if (data) {
        setDepartments(data);
      }
    };
    fetchDepartments();
  }, []);

  const syncVerificationStatus = async (userId: string) => {
    try {
      await (supabase.rpc as unknown as (fn: string) => Promise<unknown>)(
        "sync_my_email_verification",
      );
    } catch {
      // Fallback if migration not yet applied remotely
    }
    try {
      await supabase
        .from("profiles")
        .update({ is_verified: true, is_active: true })
        .eq("id", userId);
    } catch {
      // Trigger or RPC handles verification for non-admin accounts
    }
    emitSync(["notifications", "borrow_requests"]);
  };

  // Handle email confirmation, recovery links, and URL auth parameters
  useEffect(() => {
    const handleEmailConfirmation = async () => {
      if (callbackHandledRef.current) return;

      const urlParams = new URLSearchParams(window.location.search);
      const hashStr = window.location.hash.startsWith("#")
        ? window.location.hash.substring(1)
        : window.location.hash;
      const hashParams = new URLSearchParams(hashStr);

      const errorDesc =
        urlParams.get("error_description") || hashParams.get("error_description");
      const urlError = urlParams.get("error") || hashParams.get("error");
      if (errorDesc || urlError) {
        callbackHandledRef.current = true;
        setLinkStatusBanner({
          type: "warning",
          message:
            decodeURIComponent(errorDesc || urlError || "") ||
            "Your confirmation link may have expired or already been used. You can sign in directly or resend verification.",
        });
        setMode("login");
        window.history.replaceState({}, document.title, window.location.pathname);
        return;
      }

      const confirmed = urlParams.get("confirmed") || hashParams.get("confirmed");
      const confirm = urlParams.get("confirm") || hashParams.get("confirm");
      const isReset =
        urlParams.get("reset") === "true" ||
        hashParams.get("type") === "recovery" ||
        urlParams.get("type") === "recovery";
      const hasAccessToken = Boolean(hashParams.get("access_token"));
      const tokenHash = urlParams.get("token_hash");
      const code = urlParams.get("code");
      const type =
        (urlParams.get("type") as "signup" | "email" | "recovery") || "signup";
      const emailParam = urlParams.get("email") || hashParams.get("email");
      const isConfirmed =
        confirmed === "true" ||
        confirm === "true" ||
        hasAccessToken ||
        type === "signup";

      if (emailParam) {
        setFormData((prev) => ({ ...prev, email: prev.email || emailParam }));
        setPendingEmail((prev) => prev || emailParam);
      }

      if (isReset) {
        callbackHandledRef.current = true;
        setMode("reset_password");
        if (tokenHash) {
          try {
            await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "recovery" });
          } catch (e) {
            console.warn("Recovery token verify note:", e);
          }
        }
        return;
      }

      const hasCallbackParams = Boolean(
        tokenHash || code || hasAccessToken || confirmed === "true" || confirm === "true",
      );
      if (!hasCallbackParams) return;

      callbackHandledRef.current = true;

      // Read existing session first so we do not double-consume a PKCE code already exchanged by detectSessionInUrl
      let {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session && tokenHash) {
        try {
          const { data } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type,
          });
          session = data.session;
        } catch (e) {
          console.warn("Token hash verification error:", e);
        }
      } else if (!session && code) {
        try {
          const { data } = await supabase.auth.exchangeCodeForSession(code);
          session = data.session;
        } catch (e) {
          console.warn("Exchange code for session note:", e);
        }
      }

      if (!session) {
        session = (await supabase.auth.getSession()).data.session;
      }

      const activeUser = session?.user || user;

      if (isConfirmed && activeUser) {
        await syncVerificationStatus(activeUser.id);
        toast({
          title: "Email Verified",
          description: "Your account is verified and ready. Signing you in...",
        });
        window.history.replaceState({}, document.title, window.location.pathname);
        const redirectTo = urlParams.get("redirect");
        navigate(redirectTo || "/dashboard");
        return;
      }

      if (isConfirmed && !activeUser) {
        // Link was clicked from an external browser/tab without shared PKCE verifier — clear URL and prompt instant sign-in instead of trapping in OTP view
        window.history.replaceState({}, document.title, window.location.pathname);
        setOtp("");
        setMode("login");
        setLinkStatusBanner({
          type: "success",
          message: emailParam
            ? `Email confirmation link processed for ${emailParam}. Sign in with your password to continue.`
            : "Email confirmation link processed. Sign in with your email and password to continue.",
        });
        toast({
          title: "Email Confirmed",
          description: "Please sign in with your email and password to continue.",
        });
      }
    };

    handleEmailConfirmation();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        setMode("reset_password");
        return;
      }
      if ((event === "SIGNED_IN" || event === "USER_UPDATED") && session?.user) {
        const urlParams = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams(
          window.location.hash.startsWith("#")
            ? window.location.hash.substring(1)
            : "",
        );
        const isConfirmed =
          urlParams.get("confirmed") === "true" ||
          urlParams.get("confirm") === "true" ||
          Boolean(hashParams.get("access_token")) ||
          Boolean(session.user.email_confirmed_at);

        if (isConfirmed && mode !== "reset_password") {
          await syncVerificationStatus(session.user.id);
          const redirectTo = urlParams.get("redirect");
          navigate(redirectTo || "/dashboard");
        }
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [user, mode, toast, navigate]);

  // Cross-tab confirmation detection while user stays on OTP/verify screen
  useEffect(() => {
    if (mode !== "verify") return;

    const checkSessionOnReturn = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.user && session.user.email_confirmed_at) {
        await syncVerificationStatus(session.user.id);
        toast({
          title: "Email Confirmed",
          description: "Verification detected! Redirecting to your dashboard...",
        });
        navigate("/dashboard");
      }
    };

    const unsubscribeSync = subscribeSync(["notifications"], () => {
      checkSessionOnReturn();
    });

    const handleFocusOrVisible = () => {
      if (document.visibilityState === "visible") {
        checkSessionOnReturn();
      }
    };

    window.addEventListener("focus", checkSessionOnReturn);
    document.addEventListener("visibilitychange", handleFocusOrVisible);
    return () => {
      unsubscribeSync();
      window.removeEventListener("focus", checkSessionOnReturn);
      document.removeEventListener("visibilitychange", handleFocusOrVisible);
    };
  }, [mode, navigate, toast]);

  // Redirect if already logged in (except during password recovery)
  useEffect(() => {
    if (!loading && user && mode !== "reset_password") {
      const urlParams = new URLSearchParams(window.location.search);
      const redirectTo = urlParams.get("redirect");
      navigate(redirectTo || "/dashboard");
    }
  }, [user, loading, mode, navigate]);

  const handleInputChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>,
  ) => {
    const { name, value } = e.target;
    setFormData({ ...formData, [name]: value });
    if (errors[name]) {
      setErrors({ ...errors, [name]: "" });
    }
  };

  const generateOTP = () => {
    return Math.floor(100000 + Math.random() * 900000).toString();
  };

  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    const emailResult = emailSchema.safeParse(formData.email);
    if (!emailResult.success) {
      newErrors.email = emailResult.error.errors[0].message;
    }

    if (mode === "login") {
      if (!formData.password) {
        newErrors.password = "Password is required";
      }
    } else {
      const passwordResult = passwordSchema.safeParse(formData.password);
      if (!passwordResult.success) {
        newErrors.password = passwordResult.error.errors[0].message;
      }
    }

    if (mode === "register") {
      if (!formData.fullName.trim()) {
        newErrors.fullName = "Full name is required";
      }
      if (!formData.registerNumber.trim()) {
        newErrors.registerNumber = "Register number is required";
      }
      if (!formData.department) {
        newErrors.department = "Please select a department";
      }
      if (!formData.collegeName.trim()) {
        newErrors.collegeName = "College name is required";
      }
      if (formData.password !== formData.confirmPassword) {
        newErrors.confirmPassword = "Passwords don't match";
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const sendVerificationOTP = async (email: string, name: string) => {
    const otpCode = generateOTP();

    const { error: otpError } = await supabase.rpc("create_otp", {
      p_email: email,
      p_otp: otpCode,
    });

    if (otpError) {
      console.error("OTP create error:", otpError);
      if (
        otpError.message?.includes("rate") ||
        otpError.message?.includes("Too many")
      ) {
        throw new Error("Too many OTP requests. Please wait a few minutes.");
      }
      throw new Error("Failed to generate OTP");
    }

    const { data, error: emailError } = await supabase.functions.invoke(
      "send-email",
      {
        body: {
          type: "verification",
          to: email,
          name,
          otp: otpCode,
        },
      },
    );

    if (emailError) {
      throw new Error(
        "Failed to send verification email: " + emailError.message,
      );
    }

    if (data && !data.success) {
      throw new Error(data.error || "Failed to send verification email");
    }
  };

  const verifyOTP = async () => {
    setIsLoading(true);

    try {
      let isVerified = false;

      // 1. Attempt Supabase native OTP verification (verifies the 6-digit token sent via Supabase email)
      try {
        const { data: supaVerify, error: supaErr } =
          await supabase.auth.verifyOtp({
            email: pendingEmail,
            token: otp,
            type: "signup",
          });

        if (!supaErr && supaVerify?.user) {
          isVerified = true;
        }
      } catch (e) {
        console.warn("Supabase signup OTP attempt error:", e);
      }

      // Also try type: "email" if signup wasn't matched
      if (!isVerified) {
        try {
          const { data: supaVerify, error: supaErr } =
            await supabase.auth.verifyOtp({
              email: pendingEmail,
              token: otp,
              type: "email",
            });

          if (!supaErr && supaVerify?.user) {
            isVerified = true;
          }
        } catch (e) {
          // continue to RPC check
        }
      }

      // 2. Attempt custom database RPC verify_otp as fallback
      if (!isVerified) {
        const { data: verifyResult, error: verifyError } = await supabase.rpc(
          "verify_otp",
          { p_email: pendingEmail, p_otp: otp },
        );

        const isOtpValid =
          typeof verifyResult === "boolean"
            ? verifyResult
            : (verifyResult as any)?.valid;

        if (isOtpValid) {
          isVerified = true;
        } else if (verifyError) {
          console.warn("RPC verify_otp error:", verifyError);
        }
      }

      if (!isVerified) {
        toast({
          variant: "destructive",
          title: "Invalid Verification Code",
          description:
            "The code is invalid or has expired. Please check your email or click Resend.",
        });
        setIsLoading(false);
        return;
      }

      // 3. OTP / Email verified — complete sign-in if session not yet active
      let authUser = (await supabase.auth.getUser()).data.user;
      if (!authUser && formData.password) {
        const { data: signInData } = await supabase.auth.signInWithPassword({
          email: pendingEmail,
          password: formData.password,
        });
        authUser = signInData?.user || null;
      }

      if (authUser) {
        await syncVerificationStatus(authUser.id);
        // Save student profile fields cleanly while excluding security flags managed by DB triggers
        await supabase
          .from("profiles")
          .update({
            register_number: formData.registerNumber || null,
            college_name: formData.collegeName || null,
            phone: formData.phone || null,
          })
          .eq("id", authUser.id);
      }

      try {
        await supabase.functions.invoke("send-email", {
          body: {
            type: "welcome_student",
            to: pendingEmail,
            name: formData.fullName || "Student",
            email: pendingEmail,
            loginUrl: `${window.location.origin}/auth`,
          },
        });
      } catch (emailError) {
        console.log("Welcome email skipped:", emailError);
      }

      toast({
        title: "Account Verified",
        description: authUser
          ? "Your account is verified and you are now signed in."
          : "Your email is verified. Sign in with your email and password.",
      });

      setMode(authUser ? "login" : "login");
      setFormData({
        email: pendingEmail,
        password: "",
        confirmPassword: "",
        fullName: "",
        registerNumber: "",
        department: "",
        phone: "",
        collegeName: "",
        address: "",
      });
      setOtp("");
      setPendingEmail("");
      if (authUser) {
        navigate("/dashboard");
      } else {
        setLinkStatusBanner({
          type: "success",
          message: `Account ${pendingEmail} is verified. Please sign in to continue.`,
        });
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Verification Failed",
        description: error.message || "An error occurred during verification.",
      });
    }

    setIsLoading(false);
  };

  const handleCheckLinkConfirmation = async () => {
    setCheckingConfirmation(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (session?.user?.email_confirmed_at) {
        await syncVerificationStatus(session.user.id);
        toast({
          title: "Email Confirmed",
          description: "Your account is active. Redirecting...",
        });
        navigate("/dashboard");
        return;
      }

      // If confirmation link opened in another browser profile, attempt sign-in using entered credentials
      if (pendingEmail && formData.password) {
        const { data: signInData, error: signInError } =
          await supabase.auth.signInWithPassword({
            email: pendingEmail,
            password: formData.password,
          });

        if (!signInError && signInData?.user) {
          await syncVerificationStatus(signInData.user.id);
          toast({
            title: "Email Confirmed",
            description: "Welcome to LabLink!",
          });
          navigate("/dashboard");
          return;
        }
      }

      toast({
        variant: "destructive",
        title: "Not Confirmed Yet",
        description:
          "We could not detect confirmation yet. Click the link in your inbox or enter the 6-digit code.",
      });
    } finally {
      setCheckingConfirmation(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const pwdCheck = passwordSchema.safeParse(resetPasswords.password);
    if (!pwdCheck.success) {
      toast({
        variant: "destructive",
        title: "Weak Password",
        description: pwdCheck.error.errors[0].message,
      });
      return;
    }
    if (resetPasswords.password !== resetPasswords.confirm) {
      toast({
        variant: "destructive",
        title: "Password Mismatch",
        description: "Passwords do not match.",
      });
      return;
    }

    setIsLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({
        password: resetPasswords.password,
      });
      if (error) throw error;

      toast({
        title: "Password Updated",
        description: "Your password has been changed. Sign in or continue to dashboard.",
      });
      window.history.replaceState({}, document.title, window.location.pathname);
      setResetPasswords({ password: "", confirm: "" });
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.user) {
        navigate("/dashboard");
      } else {
        setMode("login");
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Reset Failed",
        description: error.message || "Could not update password. Request a fresh reset link.",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();

    const emailResult = emailSchema.safeParse(forgotPasswordEmail);
    if (!emailResult.success) {
      toast({
        variant: "destructive",
        title: "Invalid Email",
        description: emailResult.error.errors[0].message,
      });
      return;
    }

    setIsLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(
        forgotPasswordEmail,
        {
          redirectTo: `${window.location.origin}/auth?reset=true`,
        },
      );

      if (error) throw error;

      toast({
        title: "Reset Email Sent! 📧",
        description: "Check your email for a password reset link.",
      });
      setMode("login");
      setForgotPasswordEmail("");
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to send reset email.",
      });
    }
    setIsLoading(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (mode === "verify") {
      await verifyOTP();
      return;
    }

    if (!validateForm()) {
      return;
    }

    setIsLoading(true);

    try {
      if (mode === "login") {
        const { data: loginData, error } = await supabase.auth.signInWithPassword({
          email: formData.email.trim(),
          password: formData.password,
        });

        if (error) {
          if (error.message.includes("Invalid login credentials")) {
            toast({
              variant: "destructive",
              title: "Login Failed",
              description: "Invalid email or password. Please try again.",
            });
          } else if (error.message.includes("Email not confirmed")) {
            setPendingEmail(formData.email.trim());
            setMode("verify");
            toast({
              variant: "destructive",
              title: "Email Not Verified",
              description:
                "Please verify via the confirmation link in your email or enter/resend your 6-digit code.",
            });
          } else {
            toast({
              variant: "destructive",
              title: "Login Failed",
              description: error.message,
            });
          }
          setIsLoading(false);
          return;
        }

        const loggedInUser = loginData?.user || (await supabase.auth.getUser()).data.user;
        if (loggedInUser) {
          // Verify account was not deactivated by an admin
          const { data: userProfile } = await supabase
            .from("profiles")
            .select("is_active")
            .eq("id", loggedInUser.id)
            .maybeSingle();

          if (userProfile && userProfile.is_active === false) {
            await supabase.auth.signOut();
            toast({
              variant: "destructive",
              title: "Account Deactivated",
              description:
                "Your account has been deactivated. Contact your lab administrator.",
            });
            setIsLoading(false);
            return;
          }

          await syncVerificationStatus(loggedInUser.id);
          await supabase.from("login_logs").insert({
            user_id: loggedInUser.id,
            login_time: new Date().toISOString(),
          });
        }

        setLinkStatusBanner(null);
        toast({
          title: "Welcome back!",
          description: "Signed in successfully.",
        });
        const urlParams = new URLSearchParams(window.location.search);
        const redirectTo = urlParams.get("redirect");
        navigate(redirectTo || "/dashboard");
      } else {
        const cleanEmail = formData.email.trim();
        const emailDomain = cleanEmail.split("@")[1]?.toLowerCase();
        const redirectUrl = `${window.location.origin}/auth?confirmed=true&email=${encodeURIComponent(cleanEmail)}`;

        // Parallelize trusted-domain check & Supabase Auth signup to eliminate sequential lag
        const [trustedRes, signUpRes] = await Promise.all([
          emailDomain
            ? supabase
                .from("sso_trusted_domains")
                .select("auto_role, auto_approve")
                .eq("domain", emailDomain)
                .eq("is_active", true)
                .maybeSingle()
            : Promise.resolve({ data: null }),
          supabase.auth.signUp({
            email: cleanEmail,
            password: formData.password,
            options: {
              emailRedirectTo: redirectUrl,
              data: {
                full_name: formData.fullName.trim(),
                phone: formData.phone.trim() || null,
                address: formData.address.trim() || null,
                college_name: formData.collegeName.trim(),
                department_id: formData.department,
                register_number: formData.registerNumber.trim(),
              },
            },
          }),
        ]);

        const { data: signUpData, error: signUpError } = signUpRes;
        if (signUpError) {
          throw signUpError;
        }

        // Supabase returns empty identities array for already-registered emails without leaking PII
        if (signUpData.user?.identities && signUpData.user.identities.length === 0) {
          toast({
            variant: "destructive",
            title: "Account Already Exists",
            description:
              "An account with this email already exists. Please sign in or reset your password.",
          });
          setMode("login");
          setIsLoading(false);
          return;
        }

        const isAutoApproved = Boolean(trustedRes?.data?.auto_approve);
        const matchedRole = trustedRes?.data?.auto_role || null;

        // If Supabase returned an active session immediately (email confirmations disabled or auto-approved), sign user right in
        if (signUpData.session && signUpData.user) {
          await syncVerificationStatus(signUpData.user.id);
          toast({
            title: isAutoApproved && emailDomain
              ? `Domain @${emailDomain} Verified`
              : "Account Created",
            description: isAutoApproved
              ? `Approved as ${matchedRole || "member"}. Signing you in...`
              : "Your account is active. Redirecting...",
          });
          navigate("/dashboard");
          setIsLoading(false);
          return;
        }

        if (isAutoApproved) {
          toast({
            title: `Domain @${emailDomain} Verified`,
            description: `Check your email link to finish signing in (${matchedRole || "member"}).`,
          });
          setMode("login");
          setIsLoading(false);
          return;
        }

        // Switch immediately to verify UI with zero lag while dispatching OTP email in background
        setPendingEmail(cleanEmail);
        setOtp("");
        setMode("verify");
        setIsLoading(false);

        setOtpSending(true);
        sendVerificationOTP(cleanEmail, formData.fullName.trim())
          .then(() => {
            toast({
              title: "Verification Sent",
              description:
                "Click the confirmation link in your email OR enter the 6-digit code sent to your inbox.",
            });
          })
          .catch((otpErr) => {
            console.warn("Backup OTP dispatch note:", otpErr);
            toast({
              title: "Confirmation Link Sent",
              description:
                "Click the confirmation link sent to your email, then click 'I've Confirmed My Email' or sign in.",
            });
          })
          .finally(() => {
            setOtpSending(false);
          });
        return;
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "An unexpected error occurred.",
      });
    }

    setIsLoading(false);
  };

  const updateOtpDigit = (index: number, raw: string) => {
    const clean = raw.replace(/\D/g, "");
    if (!clean) {
      const chars = otp.padEnd(6, " ").split("");
      chars[index] = " ";
      setOtp(chars.join("").trimEnd().replace(/ /g, ""));
      return;
    }
    if (clean.length > 1) {
      const sliced = clean.slice(0, 6);
      setOtp(sliced);
      const nextFocus = Math.min(sliced.length - 1, 5);
      otpInputsRef.current[nextFocus]?.focus();
      return;
    }
    const chars = otp.split("");
    while (chars.length < 6) chars.push("");
    chars[index] = clean;
    const nextOtp = chars.join("").slice(0, 6);
    setOtp(nextOtp);
    if (index < 5) {
      otpInputsRef.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace") {
      const chars = otp.split("");
      if (!chars[index] && index > 0) {
        otpInputsRef.current[index - 1]?.focus();
      } else {
        chars[index] = "";
        setOtp(chars.join(""));
      }
    } else if (e.key === "ArrowLeft" && index > 0) {
      otpInputsRef.current[index - 1]?.focus();
    } else if (e.key === "ArrowRight" && index < 5) {
      otpInputsRef.current[index + 1]?.focus();
    }
  };

  const passwordStrength = (() => {
    const p = formData.password;
    if (!p) return 0;
    let score = 0;
    if (p.length >= 8) score++;
    if (/[A-Z]/.test(p) && /[a-z]/.test(p)) score++;
    if (/[0-9]/.test(p)) score++;
    if (/[^A-Za-z0-9]/.test(p)) score++;
    return score;
  })();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <div className="relative h-12 w-12">
            <div className="absolute inset-0 rounded-full border-2 border-primary/20"></div>
            <div className="absolute inset-0 rounded-full border-2 border-primary border-t-transparent animate-spin"></div>
          </div>
          <p className="text-sm text-muted-foreground font-medium">Initializing workspace...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col lg:flex-row">
      {/* Left Panel - Interactive Animated Blueprint Showcase */}
      <div className="hidden lg:flex lg:w-[46%] relative flex-col justify-between p-10 xl:p-14 overflow-hidden bg-[#09111F] text-slate-50 border-r border-slate-800/70">
        {/* Subtle Cool Shader Depth (No Pink/Neon Slop) */}
        <div className="absolute inset-0 z-0 opacity-35">
          <Iridescence
            color={[0.32, 0.62, 0.96]}
            hueShift={-0.24}
            saturation={0.45}
            brightness={0.78}
            contrast={0.9}
            speed={0.5}
            mouseReact={true}
            clickSwirl={true}
            opacity={0.75}
          />
        </div>
        <div className="absolute inset-0 z-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.06)_1px,transparent_1px)] bg-[size:36px_36px]" />
        <div className="pointer-events-none absolute inset-0 z-0 bg-gradient-to-b from-[#09111F]/70 via-[#09111F]/40 to-[#09111F]/90" />

        {/* Header Logo */}
        <motion.div
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: "easeOut" }}
          className="relative z-10 flex items-center justify-between"
        >
          <Link to="/" className="flex items-center gap-3 w-fit group">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl overflow-hidden bg-white border border-white/15 shadow-sm transition-transform duration-300 group-hover:scale-105">
              <img
                src="/lablink-logo.jpg"
                alt="LabLink"
                className="h-full w-full object-cover"
              />
            </div>
            <div className="flex flex-col leading-none">
              <span className="font-display text-xl font-semibold tracking-tight text-white">
                LabLink
              </span>
              <span className="text-[10px] text-sky-400 tracking-[0.2em] font-medium uppercase mt-0.5">
                Lab Smart
              </span>
            </div>
          </Link>

          <Link
            to="/catalog"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white border border-white/15 bg-white/5 hover:bg-white/10 px-3 py-1.5 rounded-full backdrop-blur-sm transition-colors"
          >
            <Compass className="h-3.5 w-3.5 text-sky-400" />
            Catalog
          </Link>
        </motion.div>

        {/* Main Copy + Interactive Workflow Sequence */}
        <div className="space-y-8 relative z-10 max-w-lg my-auto py-8">
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 }}
            className="space-y-4"
          >
            <div className="inline-flex items-center gap-2 rounded-full border border-sky-400/25 bg-sky-500/10 px-3 py-1 text-[11px] font-medium text-sky-300">
              <ShieldCheck className="h-3.5 w-3.5 text-sky-400" />
              Role-Based Laboratory Custody
            </div>
            <h1 className="font-display text-3xl xl:text-4xl font-semibold leading-[1.15] tracking-tight text-white">
              SMART DIGITAL LAB
              <span className="block text-sky-400 mt-1">
                INVENTORY MANAGEMENT SYSTEM
              </span>
            </h1>
            <p className="text-sm xl:text-base text-slate-300/90 leading-relaxed">
              Sign in or register with your institutional ID to request instruments,
              approve lab checkouts, and track live stock across departments.
            </p>
          </motion.div>

          {/* Animated Staggered Real Workflow Items */}
          <div className="space-y-3">
            {[
              {
                icon: QrCode,
                title: "QR Serialized Asset Tracking",
                desc: "Scan equipment labels for live availability, specs, and unit history.",
                delay: 0.2,
              },
              {
                icon: ClipboardCheck,
                title: "Instant Borrow & Return Approvals",
                desc: "Realtime notifications sync requests between students, staff, and technicians.",
                delay: 0.3,
              },
              {
                icon: Layers,
                title: "Department-Level Governance",
                desc: "Separate controls for Admin, Staff, Technician, and Student accounts.",
                delay: 0.4,
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <motion.div
                  key={item.title}
                  initial={{ opacity: 0, x: -16 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.45, delay: item.delay }}
                  whileHover={{ x: 4 }}
                  className="flex items-start gap-3.5 rounded-2xl border border-white/10 bg-slate-900/55 backdrop-blur-md p-3.5 transition-colors hover:border-sky-400/30 hover:bg-slate-900/75"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 border border-sky-400/20 text-sky-400">
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-white">{item.title}</p>
                    <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                      {item.desc}
                    </p>
                  </div>
                </motion.div>
              );
            })}
          </div>
        </div>

        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, delay: 0.5 }}
          className="relative z-10 flex items-center justify-between border-t border-white/10 pt-5 text-xs text-slate-400"
        >
          <span>© 2026 LabLink</span>
          <span>Engineered by Alphax Heros</span>
        </motion.div>
      </div>

      {/* Right Panel - Clean Animated Workspace */}
      <div className="flex-1 flex flex-col justify-between p-5 sm:p-8 lg:p-12 bg-slate-50/60 dark:bg-background overflow-y-auto">
        {/* Top Utility Strip */}
        <div className="w-full max-w-md mx-auto flex items-center justify-between mb-6">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Home
          </Link>
          <Link
            to="/catalog"
            className="lg:hidden inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
          >
            Browse Catalog
          </Link>
        </div>

        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
          className="w-full max-w-md mx-auto my-auto"
        >
          {/* Mobile Brand Header */}
          <div className="mb-6 flex flex-col items-center lg:hidden">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl overflow-hidden bg-white border border-border shadow-xs">
              <img
                src="/lablink-logo.jpg"
                alt="LabLink"
                className="h-full w-full object-cover"
              />
            </div>
            <span className="font-display text-lg font-semibold text-foreground mt-2">
              LabLink
            </span>
          </div>

          <Card className="border border-border/70 bg-card shadow-sm rounded-2xl overflow-hidden">
            <CardHeader className="space-y-4 pt-7 pb-3 px-6 sm:px-8">
              {/* Animated Segmented Auth Mode Toggle for Login / Register */}
              {(mode === "login" || mode === "register") && (
                <div className="grid grid-cols-2 p-1 rounded-xl bg-muted/70 border border-border/50 relative">
                  {(["login", "register"] as const).map((tab) => {
                    const active = mode === tab;
                    return (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => {
                          setErrors({});
                          setMode(tab);
                        }}
                        className={`relative z-10 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors ${
                          active
                            ? "text-foreground"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="authModePill"
                            transition={{ type: "spring", stiffness: 380, damping: 32 }}
                            className="absolute inset-0 rounded-lg bg-background shadow-xs border border-border/60 -z-10"
                          />
                        )}
                        {tab === "login" ? "Sign In" : "Create Account"}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="text-center">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={mode}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.16 }}
                  >
                    <CardTitle className="font-display text-xl sm:text-2xl font-semibold tracking-tight">
                      {mode === "login"
                        ? "Welcome back"
                        : mode === "verify"
                          ? "Verify Your Email"
                          : mode === "forgot_password"
                            ? "Reset Password"
                            : mode === "reset_password"
                              ? "Set New Password"
                              : "Student Registration"}
                    </CardTitle>
                    <CardDescription className="text-xs sm:text-sm mt-1">
                      {mode === "login"
                        ? "Sign in with your institutional credentials"
                        : mode === "verify"
                          ? `Confirm via the link in ${pendingEmail || "your inbox"} or enter your 6-digit code`
                          : mode === "forgot_password"
                            ? "Enter your registered email to receive a reset link"
                            : mode === "reset_password"
                              ? "Choose a strong new password for your account"
                              : "Create your account to request lab equipment"}
                    </CardDescription>
                  </motion.div>
                </AnimatePresence>
              </div>
            </CardHeader>

            <CardContent className="pb-7 pt-2 px-6 sm:px-8">
              {linkStatusBanner && (
                <div
                  className={`mb-5 flex items-start gap-2.5 rounded-xl border p-3 text-xs sm:text-sm ${
                    linkStatusBanner.type === "success"
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : linkStatusBanner.type === "warning"
                        ? "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                        : "border-primary/30 bg-primary/10 text-primary"
                  }`}
                >
                  {linkStatusBanner.type === "success" ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  )}
                  <span>{linkStatusBanner.message}</span>
                </div>
              )}

              <AnimatePresence mode="wait">
                <motion.div
                  key={mode}
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.2 }}
                >
                  {mode === "forgot_password" ? (
                    <form onSubmit={handleForgotPassword} className="space-y-4">
                      <div className="space-y-2">
                        <Label htmlFor="forgotEmail" className="font-medium">Email Address</Label>
                        <div className="relative">
                          <Mail className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            id="forgotEmail"
                            type="email"
                            placeholder="name@example.com"
                            className="pl-10 h-11 rounded-xl"
                            value={forgotPasswordEmail}
                            onChange={(e) => setForgotPasswordEmail(e.target.value)}
                          />
                        </div>
                      </div>
                      <Button
                        type="submit"
                        size="lg"
                        className="w-full h-11 rounded-xl font-semibold"
                        disabled={isLoading}
                      >
                        {isLoading ? "Sending..." : "Send Reset Link"}
                      </Button>
                      <button
                        type="button"
                        onClick={() => setMode("login")}
                        className="w-full text-sm font-medium text-muted-foreground hover:text-foreground transition-colors mt-2"
                      >
                        Back to Sign In
                      </button>
                    </form>
                  ) : mode === "reset_password" ? (
                    <form onSubmit={handleResetPassword} className="space-y-4">
                      <div className="space-y-2">
                        <Label htmlFor="newPassword" className="font-medium">New Password *</Label>
                        <div className="relative">
                          <Lock className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            id="newPassword"
                            type={showPassword ? "text" : "password"}
                            placeholder="Min 8 chars, mixed case, number & symbol"
                            className="pl-10 pr-10 h-11 rounded-xl"
                            value={resetPasswords.password}
                            onChange={(e) =>
                              setResetPasswords({ ...resetPasswords, password: e.target.value })
                            }
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          >
                            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="confirmNewPassword" className="font-medium">Confirm Password *</Label>
                        <div className="relative">
                          <Lock className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            id="confirmNewPassword"
                            type={showPassword ? "text" : "password"}
                            placeholder="Re-enter new password"
                            className="pl-10 h-11 rounded-xl"
                            value={resetPasswords.confirm}
                            onChange={(e) =>
                              setResetPasswords({ ...resetPasswords, confirm: e.target.value })
                            }
                          />
                        </div>
                      </div>
                      <Button
                        type="submit"
                        size="lg"
                        className="w-full h-11 rounded-xl font-semibold"
                        disabled={isLoading}
                      >
                        {isLoading ? "Updating..." : "Update Password"}
                      </Button>
                      <button
                        type="button"
                        onClick={() => setMode("login")}
                        className="w-full text-sm font-medium text-muted-foreground hover:text-foreground transition-colors"
                      >
                        Back to Sign In
                      </button>
                    </form>
                  ) : (
                    <form onSubmit={handleSubmit} className="space-y-4">
                      {mode === "verify" ? (
                        <div className="space-y-5">
                          <div className="rounded-xl border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground space-y-2">
                            <p className="font-medium text-foreground">
                              Two ways to complete verification:
                            </p>
                            <p>
                              1. Click the confirmation link we emailed you, then click{" "}
                              <span className="font-semibold text-foreground">I&apos;ve Confirmed My Email</span> below.
                            </p>
                            <p>
                              2. Or enter the 6-digit backup verification code from your inbox.
                            </p>
                            {otpSending && (
                              <p className="text-primary flex items-center gap-1.5 font-medium pt-0.5">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                Dispatching 6-digit code to {pendingEmail}...
                              </p>
                            )}
                          </div>

                          <div className="space-y-2.5">
                            <Label htmlFor="otp-0" className="font-medium text-center block">
                              6-Digit Verification Code
                            </Label>
                            <div className="flex items-center justify-center gap-2 sm:gap-2.5">
                              {Array.from({ length: 6 }).map((_, idx) => (
                                <input
                                  key={idx}
                                  id={`otp-${idx}`}
                                  ref={(el) => {
                                    otpInputsRef.current[idx] = el;
                                  }}
                                  type="text"
                                  inputMode="numeric"
                                  autoComplete="one-time-code"
                                  maxLength={6}
                                  aria-label={`Digit ${idx + 1}`}
                                  value={otp[idx] || ""}
                                  onChange={(e) => updateOtpDigit(idx, e.target.value)}
                                  onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                                  onPaste={(e) => {
                                    e.preventDefault();
                                    const pasted = e.clipboardData
                                      .getData("text")
                                      .replace(/\D/g, "")
                                      .slice(0, 6);
                                    if (pasted) {
                                      setOtp(pasted);
                                      otpInputsRef.current[Math.min(pasted.length - 1, 5)]?.focus();
                                    }
                                  }}
                                  className="h-12 w-10 sm:h-14 sm:w-12 rounded-xl border border-input bg-background text-center font-mono text-xl font-bold text-foreground shadow-sm transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                                />
                              ))}
                            </div>
                          </div>

                          <Button
                            type="submit"
                            size="lg"
                            className="w-full h-11 rounded-xl font-semibold"
                            disabled={isLoading || otp.length !== 6}
                          >
                            {isLoading ? "Verifying..." : "Verify Code & Continue"}
                          </Button>

                          <Button
                            type="button"
                            variant="outline"
                            size="lg"
                            className="w-full h-11 rounded-xl font-medium gap-2"
                            onClick={handleCheckLinkConfirmation}
                            disabled={checkingConfirmation}
                          >
                            {checkingConfirmation ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <RefreshCw className="h-4 w-4" />
                            )}
                            I&apos;ve Confirmed My Email — Continue
                          </Button>

                          <div className="flex items-center justify-between text-xs sm:text-sm pt-1">
                            <button
                              type="button"
                              onClick={async () => {
                                setOtpSending(true);
                                try {
                                  await Promise.allSettled([
                                    supabase.auth.resend({
                                      type: "signup",
                                      email: pendingEmail,
                                      options: {
                                        emailRedirectTo: `${window.location.origin}/auth?confirmed=true&email=${encodeURIComponent(pendingEmail)}`,
                                      },
                                    }),
                                    sendVerificationOTP(pendingEmail, formData.fullName || "User"),
                                  ]);
                                  toast({
                                    title: "Verification Resent",
                                    description:
                                      "Check your inbox for a fresh confirmation link and 6-digit code.",
                                  });
                                } finally {
                                  setOtpSending(false);
                                }
                              }}
                              className="text-primary hover:underline font-semibold"
                            >
                              Resend Link &amp; Code
                            </button>
                            <button
                              type="button"
                              onClick={() => setMode("login")}
                              className="text-muted-foreground hover:text-foreground font-medium"
                            >
                              Sign In Instead
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          {mode === "register" && (
                            <div className="grid grid-cols-1 gap-5 animate-in fade-in slide-in-from-bottom-2 duration-300">
                              <div className="space-y-2">
                                <Label htmlFor="fullName" className="font-medium">Full Name *</Label>
                                <div className="relative">
                                  <User className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground/70" />
                                  <Input
                                    id="fullName"
                                    name="fullName"
                                    placeholder="John Doe"
                                    className={`pl-11 h-12 rounded-xl bg-background/50 border-border/50 focus:bg-background transition-colors ${errors.fullName ? "border-destructive/50 focus:border-destructive" : ""}`}
                                    value={formData.fullName}
                                    onChange={handleInputChange}
                                  />
                                </div>
                                {errors.fullName && (
                                  <p className="text-xs text-destructive flex items-center gap-1 mt-1">
                                    <span className="h-1 w-1 rounded-full bg-destructive"></span> {errors.fullName}
                                  </p>
                                )}
                              </div>

                              <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-2">
                                  <Label htmlFor="registerNumber" className="font-medium">
                                    Register No. *
                                  </Label>
                                  <div className="relative">
                                    <Hash className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground/70" />
                                    <Input
                                      id="registerNumber"
                                      name="registerNumber"
                                      placeholder="EX: 123456"
                                      className={`pl-11 h-12 rounded-xl bg-background/50 border-border/50 focus:bg-background transition-colors ${errors.registerNumber ? "border-destructive/50" : ""}`}
                                      value={formData.registerNumber}
                                      onChange={handleInputChange}
                                    />
                                  </div>
                                </div>

                                <div className="space-y-2">
                                  <Label htmlFor="phone" className="font-medium">
                                    Phone (Opt)
                                  </Label>
                                  <div className="relative">
                                    <Phone className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground/70" />
                                    <Input
                                      id="phone"
                                      name="phone"
                                      type="tel"
                                      placeholder="9876543210"
                                      className="pl-11 h-12 rounded-xl bg-background/50 border-border/50 focus:bg-background transition-colors"
                                      value={formData.phone}
                                      onChange={handleInputChange}
                                    />
                                  </div>
                                </div>
                              </div>
                              
                              <div className="space-y-2">
                                <Label htmlFor="department" className="font-medium">Department *</Label>
                                <div className="relative">
                                  <Building2 className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground/70 pointer-events-none" />
                                  <select
                                    id="department"
                                    name="department"
                                    aria-label="Select Department"
                                    className={`flex h-12 w-full appearance-none rounded-xl border border-border/50 bg-background/50 px-4 py-2 pl-11 text-sm shadow-sm transition-colors focus:bg-background focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary ${errors.department ? "border-destructive/50" : ""}`}
                                    value={formData.department}
                                    onChange={handleInputChange}
                                  >
                                    <option value="" disabled>Select your department</option>
                                    {departments.map((dept) => (
                                      <option key={dept.id} value={dept.id}>
                                        {dept.name}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                {errors.department && (
                                  <p className="text-xs text-destructive mt-1">{errors.department}</p>
                                )}
                              </div>

                              <div className="space-y-2">
                                <Label htmlFor="collegeName" className="font-medium">College Name *</Label>
                                <div className="relative">
                                  <Building2 className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground/70" />
                                  <Input
                                    id="collegeName"
                                    name="collegeName"
                                    placeholder="Enter your college name"
                                    className={`pl-11 h-12 rounded-xl bg-background/50 border-border/50 focus:bg-background transition-colors ${errors.collegeName ? "border-destructive/50" : ""}`}
                                    value={formData.collegeName}
                                    onChange={handleInputChange}
                                  />
                                </div>
                                {errors.collegeName && (
                                  <p className="text-xs text-destructive mt-1">{errors.collegeName}</p>
                                )}
                              </div>
                            </div>
                          )}

                          <div className="space-y-2">
                            <Label htmlFor="email" className="font-medium">Email Address {mode === "register" ? "*" : ""}</Label>
                            <div className="relative">
                              <Mail className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground/70" />
                              <Input
                                id="email"
                                name="email"
                                type="email"
                                placeholder="name@example.com"
                                className={`pl-11 h-12 rounded-xl bg-background/50 border-border/50 focus:bg-background transition-colors ${errors.email ? "border-destructive/50" : ""}`}
                                value={formData.email}
                                onChange={handleInputChange}
                              />
                            </div>
                            {errors.email && (
                              <p className="text-xs text-destructive flex items-center gap-1 mt-1">
                                <span className="h-1 w-1 rounded-full bg-destructive"></span> {errors.email}
                              </p>
                            )}
                          </div>

                          <div className="space-y-2">
                            <Label htmlFor="password" className="font-medium">Password {mode === "register" ? "*" : ""}</Label>
                            <div className="relative">
                              <Lock className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground/70" />
                              <Input
                                id="password"
                                name="password"
                                type={showPassword ? "text" : "password"}
                                placeholder="••••••••"
                                className={`pl-11 pr-11 h-12 rounded-xl bg-background/50 border-border/50 focus:bg-background transition-colors tracking-widest placeholder:tracking-normal ${errors.password ? "border-destructive/50" : ""}`}
                                value={formData.password}
                                onChange={handleInputChange}
                              />
                              <button
                                type="button"
                                onClick={() => setShowPassword(!showPassword)}
                                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground/70 hover:text-foreground transition-colors"
                              >
                                {showPassword ? (
                                  <EyeOff className="h-5 w-5" />
                                ) : (
                                  <Eye className="h-5 w-5" />
                                )}
                              </button>
                            </div>
                            {errors.password && (
                              <p className="text-xs text-destructive flex items-center gap-1 mt-1">
                                <span className="h-1 w-1 rounded-full bg-destructive"></span> {errors.password}
                              </p>
                            )}
                            {mode === "register" && formData.password && (
                              <div className="space-y-1 pt-1">
                                <div className="grid grid-cols-4 gap-1.5">
                                  {[1, 2, 3, 4].map((lvl) => (
                                    <div
                                      key={lvl}
                                      className={`h-1 rounded-full transition-colors duration-300 ${
                                        passwordStrength >= lvl
                                          ? passwordStrength <= 1
                                            ? "bg-red-500"
                                            : passwordStrength <= 2
                                              ? "bg-amber-500"
                                              : passwordStrength === 3
                                                ? "bg-sky-500"
                                                : "bg-emerald-500"
                                          : "bg-muted"
                                      }`}
                                    />
                                  ))}
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                  Strength:{" "}
                                  <span className="font-medium text-foreground">
                                    {passwordStrength <= 1
                                      ? "Weak"
                                      : passwordStrength === 2
                                        ? "Fair"
                                        : passwordStrength === 3
                                          ? "Good"
                                          : "Strong"}
                                  </span>
                                </p>
                              </div>
                            )}
                          </div>

                          {mode === "register" && (
                            <div className="space-y-2 animate-in fade-in slide-in-from-bottom-2 duration-300">
                              <Label htmlFor="confirmPassword" className="font-medium">
                                Confirm Password *
                              </Label>
                              <div className="relative">
                                <Lock className="absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground/70" />
                                <Input
                                  id="confirmPassword"
                                  name="confirmPassword"
                                  type={showPassword ? "text" : "password"}
                                  placeholder="••••••••"
                                  className={`pl-11 h-12 rounded-xl bg-background/50 border-border/50 focus:bg-background transition-colors tracking-widest placeholder:tracking-normal ${errors.confirmPassword ? "border-destructive/50" : ""}`}
                                  value={formData.confirmPassword}
                                  onChange={handleInputChange}
                                />
                              </div>
                              {errors.confirmPassword && (
                                <p className="text-xs text-destructive mt-1">{errors.confirmPassword}</p>
                              )}
                            </div>
                          )}

                          {mode === "login" && (
                            <div className="flex items-center justify-end">
                              <button
                                type="button"
                                onClick={() => setMode("forgot_password")}
                                className="text-sm font-medium text-primary hover:text-primary/80 transition-colors"
                              >
                                Forgot password?
                              </button>
                            </div>
                          )}

                          <Button
                            type="submit"
                            size="lg"
                            className="w-full h-11 rounded-xl text-base font-semibold transition-all group"
                            disabled={isLoading}
                          >
                            {isLoading ? (
                               <span className="flex items-center gap-2">
                                <Loader2 className="h-4 w-4 animate-spin" /> Please wait...
                               </span>
                            ) : mode === "login" ? (
                              <span className="flex items-center gap-2">
                                Sign In <ArrowRight className="h-4 w-4 group-hover:translate-x-1 transition-transform" />
                              </span>
                            ) : (
                               <span className="flex items-center gap-2">
                                Create Account <ArrowRight className="h-4 w-4 group-hover:translate-x-1 transition-transform" />
                               </span>
                            )}
                          </Button>

                          <div className="mt-6 text-center text-sm font-medium text-muted-foreground">
                            {mode === "login" ? (
                              <>
                                Don't have an account?{" "}
                                <button
                                  type="button"
                                  onClick={() => setMode("register")}
                                  className="text-primary hover:text-primary/80 transition-colors"
                                >
                                  Register here
                                </button>
                              </>
                            ) : (
                              <>
                                Already have an account?{" "}
                                <button
                                  type="button"
                                  onClick={() => setMode("login")}
                                  className="text-primary hover:text-primary/80 transition-colors"
                                >
                                  Sign In Instead
                                </button>
                              </>
                            )}
                          </div>
                        </>
                      )}
                    </form>
                  )}
                </motion.div>
              </AnimatePresence>
            </CardContent>
          </Card>
        </motion.div>

        <div className="w-full max-w-md mx-auto mt-6 text-center text-[11px] text-muted-foreground lg:hidden">
          © 2026 LabLink · Smart Digital Lab Inventory Management System
        </div>
      </div>
    </div>
  );
}
