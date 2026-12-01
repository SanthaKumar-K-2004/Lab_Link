import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { SmtpClient } from "https://deno.land/x/smtp@v0.7.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  getCorsHeaders,
  jsonResponse,
  handleHealthz,
  escapeHtml,
  sanitizeAppUrl,
  logStructured,
} from "../_shared/security.ts";

function generateSecureOtp(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

interface EmailRequest {
  type:
    | "confirmation"
    | "welcome_student"
    | "welcome_staff"
    | "password_reset"
    | "activation"
    | "resend_confirmation"
    | "credentials"
    | "verification";
  to: string;
  name: string;
  email?: string;
  password?: string;
  role?: string;
  otp?: string;
  confirmationLink?: string;
  loginUrl?: string;
}

// ── Security: Allowed email types and domain validation ──
const ALLOWED_TYPES = [
  "confirmation",
  "welcome_student",
  "welcome_staff",
  "password_reset",
  "activation",
  "resend_confirmation",
  "credentials",
  "verification",
];

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Beautiful HTML Email Templates
const getEmailTemplate = (
  type: string,
  data: EmailRequest,
): { subject: string; html: string } => {
  const styles = `
    <style>
      body { margin: 0; padding: 0; background: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
      .container { max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1); }
      .header { background: linear-gradient(135deg, #0891B2 0%, #1E3A8A 100%); padding: 40px 30px; text-align: center; }
      .header h1 { color: #ffffff; margin: 0; font-size: 28px; }
      .header p { color: rgba(255,255,255,0.9); margin: 10px 0 0; font-size: 14px; }
      .content { padding: 40px 30px; }
      .content h2 { color: #1e293b; margin: 0 0 15px; font-size: 24px; }
      .content p { color: #64748b; line-height: 1.7; font-size: 16px; margin: 0 0 15px; }
      .button { display: inline-block; background: linear-gradient(135deg, #0891B2 0%, #0E7490 100%); color: #ffffff !important; padding: 16px 40px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px; margin: 20px 0; }
      .cred-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin: 20px 0; }
      .cred-item { padding: 12px 0; border-bottom: 1px solid #e2e8f0; }
      .cred-item:last-child { border-bottom: none; }
      .cred-label { color: #94a3b8; font-size: 12px; text-transform: uppercase; margin: 0 0 5px; font-weight: 600; }
      .cred-value { color: #1e293b; font-size: 18px; font-weight: 600; margin: 0; font-family: monospace; }
      .warning { background: #fef3c7; border-left: 4px solid #f59e0b; padding: 15px 20px; border-radius: 0 8px 8px 0; margin: 20px 0; }
      .warning p { color: #92400e; margin: 0; font-size: 14px; }
      .success { background: #dcfce7; border-left: 4px solid #22c55e; padding: 15px 20px; border-radius: 0 8px 8px 0; margin: 20px 0; }
      .success p { color: #166534; margin: 0; font-size: 14px; }
      .otp-box { background: #f0f9ff; border: 2px solid #0891B2; border-radius: 12px; padding: 20px; margin: 20px 0; text-align: center; }
      .otp-code { color: #0891B2; font-size: 36px; font-weight: 700; letter-spacing: 8px; font-family: monospace; }
      .role-badge { display: inline-block; background: linear-gradient(135deg, #0891B2 0%, #0E7490 100%); color: #ffffff; padding: 8px 20px; border-radius: 20px; font-size: 14px; font-weight: 600; }
      .footer { background: #f8fafc; padding: 25px 30px; text-align: center; border-top: 1px solid #e2e8f0; }
      .footer p { color: #94a3b8; margin: 5px 0; font-size: 12px; }
      .footer a { color: #0891B2; text-decoration: none; }
      ul { color: #64748b; line-height: 1.8; padding-left: 20px; }
    </style>
  `;

  const loginUrl = escapeHtml(
    sanitizeAppUrl(data.loginUrl, "https://lab-link-ten.vercel.app/auth"),
  );
  const safeName = escapeHtml(data.name || "User");
  const safeEmail = escapeHtml(data.email || data.to);
  const safePassword = escapeHtml(data.password || "********");
  const safeRole = escapeHtml(data.role || "User");
  const safeOtp = escapeHtml(data.otp || "------");
  const safeConfirmUrl = escapeHtml(
    sanitizeAppUrl(
      data.confirmationLink,
      "https://lab-link-ten.vercel.app/auth",
    ),
  );

  switch (type) {
    case "verification":
      return {
        subject: "🔑 LabLink - Your Verification Code",
        html: `<!DOCTYPE html><html><head><meta charset="utf-8">${styles}</head><body>
<div class="container">
  <div class="header"><h1>🔬 LabLink</h1><p>Smart Digital Lab Inventory Management System</p></div>
  <div class="content">
    <h2>Hi ${safeName}!</h2>
    <p>Your email verification code is:</p>
    <div class="otp-box"><p class="otp-code">${safeOtp}</p></div>
    <div class="warning"><p>⏰ This code expires in 10 minutes. Do not share it with anyone.</p></div>
    <p style="color:#94a3b8;font-size:14px;text-align:center;">If you didn't request this, ignore this email.</p>
  </div>
  <div class="footer"><p>© 2026 LabLink - Smart Digital Lab Inventory Management System</p></div>
</div></body></html>`,
      };

    case "confirmation":
    case "resend_confirmation":
      return {
        subject: "🔬 LabLink - Verify Your Email Address",
        html: `<!DOCTYPE html><html><head><meta charset="utf-8">${styles}</head><body>
<div class="container">
  <div class="header"><h1>🔬 LabLink</h1><p>Smart Digital Lab Inventory Management System</p></div>
  <div class="content">
    <h2>Welcome, ${safeName}!</h2>
    <p>Please verify your email address by clicking the button below:</p>
    <div style="text-align:center;"><a href="${safeConfirmUrl}" class="button">✓ Verify My Email</a></div>
    <div class="warning"><p>⏰ This verification link will expire in 24 hours.</p></div>
    <p style="color:#94a3b8;font-size:14px;text-align:center;">If you didn't create an account, you can safely ignore this email.</p>
  </div>
  <div class="footer"><p>Need help? Contact your administrator</p><p>© 2026 LabLink</p></div>
</div></body></html>`,
      };

    case "credentials":
      return {
        subject: "🔐 LabLink - Your Login Credentials",
        html: `<!DOCTYPE html><html><head><meta charset="utf-8">${styles}</head><body>
<div class="container">
  <div class="header"><h1>🔬 LabLink</h1><p>Lab Inventory Management System</p></div>
  <div class="content">
    <h2>Hello, ${safeName}! 👋</h2>
    <p>Your LabLink account has been created. Here are your login credentials:</p>
    <div class="cred-box">
      <div class="cred-item"><p class="cred-label">Email</p><p class="cred-value">${safeEmail}</p></div>
      <div class="cred-item"><p class="cred-label">Password</p><p class="cred-value">${safePassword}</p></div>
      <div class="cred-item"><p class="cred-label">Role</p><p class="cred-value">${safeRole}</p></div>
    </div>
    <div class="warning"><p>⚠️ <strong>Important:</strong> Please change your password after first login for security.</p></div>
    <div style="text-align:center;"><a href="${loginUrl}" class="button">🔐 Login to LabLink</a></div>
  </div>
  <div class="footer"><p>Keep this email safe - it contains your login details</p><p>© 2026 LabLink</p></div>
</div></body></html>`,
      };

    case "activation":
    case "welcome_student":
      return {
        subject: "🎉 LabLink - Your Account is Now Active!",
        html: `<!DOCTYPE html><html><head><meta charset="utf-8">${styles}</head><body>
<div class="container">
  <div class="header"><h1>🔬 LabLink</h1><p>Lab Inventory Management System</p></div>
  <div class="content">
    <div class="success"><p>✅ <strong>Your account has been activated!</strong></p></div>
    <h2 style="text-align:center;">Welcome to LabLink, ${safeName}! 🎉</h2>
    <p style="text-align:center;">Your student account is now active. You can log in and start using the system.</p>
    <div class="cred-box">
      <div class="cred-item"><p class="cred-label">Login Email</p><p class="cred-value">${safeEmail}</p></div>
    </div>
    <h3 style="color:#1e293b;font-size:16px;margin:25px 0 10px;">🚀 What You Can Do</h3>
    <ul>
      <li>Browse available lab equipment</li>
      <li>Submit borrow requests</li>
      <li>Track your active borrowings</li>
      <li>Receive notifications for approvals</li>
    </ul>
    <div style="text-align:center;"><a href="${loginUrl}" class="button">🔐 Login Now</a></div>
  </div>
  <div class="footer"><p>Need help? Contact your lab administrator</p><p>© 2026 LabLink</p></div>
</div></body></html>`,
      };

    case "welcome_staff": {
      const roleDesc =
        data.role === "Staff"
          ? "<li>Manage inventory items</li><li>Approve borrow requests</li><li>Issue and receive items</li><li>Generate reports</li>"
          : data.role === "Technician"
            ? "<li>Handle maintenance requests</li><li>Update equipment status</li><li>Log repair activities</li><li>Mark items repaired/scrapped</li>"
            : "<li>Full system administration</li><li>Manage users and roles</li><li>Configure system settings</li><li>Access all reports</li>";

      return {
        subject: `🔬 LabLink - Your ${safeRole} Account is Ready`,
        html: `<!DOCTYPE html><html><head><meta charset="utf-8">${styles}</head><body>
<div class="container">
  <div class="header"><h1>🔬 LabLink</h1><p>Lab Inventory Management System</p></div>
  <div class="content">
    <h2 style="text-align:center;">Welcome to the Team, ${safeName}! 👋</h2>
    <p style="text-align:center;">Your account has been created by the administrator.</p>
    <div style="text-align:center;margin:20px 0;"><span class="role-badge">${safeRole}</span></div>
    <div class="cred-box">
      <div class="cred-item"><p class="cred-label">Login Email</p><p class="cred-value">${safeEmail}</p></div>
      ${data.password ? `<div class="cred-item"><p class="cred-label">Temporary Password</p><p class="cred-value">${safePassword}</p></div>` : ""}
    </div>
    <div class="warning"><p>⚠️ <strong>Important:</strong> Please change your password after first login.</p></div>
    <h3 style="color:#1e293b;font-size:16px;margin:25px 0 10px;">📋 Your Permissions Include</h3>
    <ul>${roleDesc}</ul>
    <div style="text-align:center;"><a href="${loginUrl}" class="button">🔐 Login to LabLink</a></div>
  </div>
  <div class="footer"><p>Questions? Contact your administrator</p><p>© 2026 LabLink</p></div>
</div></body></html>`,
      };
    }

    case "password_reset":
      return {
        subject: "🔐 LabLink - Password Reset Request",
        html: `<!DOCTYPE html><html><head><meta charset="utf-8">${styles}</head><body>
<div class="container">
  <div class="header"><h1>🔬 LabLink</h1><p>Lab Inventory Management System</p></div>
  <div class="content">
    <h2>Password Reset Request 🔐</h2>
    <p>Hi ${safeName}, we received a request to reset your password. Click the button below:</p>
    <div style="text-align:center;"><a href="${safeConfirmUrl}" class="button">Reset Password</a></div>
    <div class="warning"><p>⏰ This link expires in 1 hour. If you didn't request this, ignore this email.</p></div>
  </div>
  <div class="footer"><p>© 2026 LabLink</p></div>
</div></body></html>`,
      };

    default:
      return {
        subject: "LabLink Notification",
        html: `<p>Hello ${safeName}, you have a notification from LabLink.</p>`,
      };
  }
};

const handler = async (req: Request): Promise<Response> => {
  const requestId = crypto.randomUUID();
  const corsHeaders = getCorsHeaders(req, "GET, POST, OPTIONS");

  const healthResp = handleHealthz(req, "send-email", corsHeaders);
  if (healthResp) return healthResp;

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Method not allowed" }, 405, corsHeaders);
  }

  try {
    const authHeader = req.headers.get("Authorization") || req.headers.get("authorization");
    if (!authHeader) {
      return jsonResponse({ success: false, error: "Missing Authorization header" }, 401, corsHeaders);
    }

    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    const isServiceRole =
      Boolean(supabaseServiceKey) &&
      (token === supabaseServiceKey || authHeader === `Bearer ${supabaseServiceKey}`);

    let isAnon = false;
    let authUser: any = null;
    let callerRole = "";

    const supabaseAdmin =
      supabaseUrl && supabaseServiceKey
        ? createClient(supabaseUrl, supabaseServiceKey, {
            auth: { autoRefreshToken: false, persistSession: false },
          })
        : null;

    if (!isServiceRole) {
      if (
        Boolean(supabaseAnonKey) &&
        (token === supabaseAnonKey || authHeader === `Bearer ${supabaseAnonKey}`)
      ) {
        isAnon = true;
      } else {
        const supabase = createClient(supabaseUrl, supabaseAnonKey || supabaseServiceKey, {
          auth: { autoRefreshToken: false, persistSession: false },
          global: { headers: { Authorization: authHeader } },
        });

        const { data: userData, error: authError } = await supabase.auth.getUser(token);
        if (authError || !userData?.user) {
          return jsonResponse({ success: false, error: "Unauthorized: Invalid or expired token" }, 401, corsHeaders);
        }
        authUser = userData.user;
        if (supabaseAdmin) {
          const { data: roleData } = await supabaseAdmin
            .from("user_roles")
            .select("role")
            .eq("user_id", authUser.id)
            .maybeSingle();
          callerRole = roleData?.role || "";
        }
      }
    }

    const GMAIL_USER = Deno.env.get("GMAIL_USER");
    const GMAIL_APP_PASSWORD = Deno.env.get("GMAIL_APP_PASSWORD");
    if (!GMAIL_USER || !GMAIL_APP_PASSWORD) {
      return jsonResponse(
        { success: false, error: "Email service not configured on server." },
        500,
        corsHeaders,
      );
    }

    const emailData: EmailRequest = await req.json();
    if (!ALLOWED_TYPES.includes(emailData.type)) {
      return jsonResponse({ success: false, error: "Invalid email type" }, 400, corsHeaders);
    }

    const cleanRecipient = (emailData.to || "").trim().toLowerCase();
    if (!cleanRecipient || !isValidEmail(cleanRecipient)) {
      return jsonResponse({ success: false, error: "Invalid recipient email" }, 400, corsHeaders);
    }
    emailData.to = cleanRecipient;

    // ── Role-Based Authorization for non-verification emails ──
    if (!isServiceRole && emailData.type !== "verification") {
      const isPrivileged = callerRole === "admin" || callerRole === "staff";
      const isSelfVerificationLink =
        (emailData.type === "confirmation" || emailData.type === "resend_confirmation") &&
        authUser?.email?.toLowerCase() === cleanRecipient;

      if (isAnon || (!isPrivileged && !isSelfVerificationLink)) {
        logStructured("WARN", "send-email", requestId, "forbidden_email_type", {
          type: emailData.type,
          callerRole: callerRole || (isAnon ? "anon" : "unknown"),
        });
        return jsonResponse(
          { success: false, error: "Forbidden: Insufficient permissions to send this email type" },
          403,
          corsHeaders,
        );
      }
    }

    // ── Server-Side CSPRNG OTP Issuance for Verification Emails ──
    if (emailData.type === "verification") {
      if (!supabaseAdmin) {
        return jsonResponse({ success: false, error: "OTP verification store unavailable" }, 500, corsHeaders);
      }

      // Enforce per-recipient hourly rate limit (max 5 requests/hour)
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const { count: recentCount } = await supabaseAdmin
        .from("otp_verifications")
        .select("*", { count: "exact", head: true })
        .eq("email", cleanRecipient)
        .gt("created_at", oneHourAgo);

      if ((recentCount || 0) >= 5) {
        return jsonResponse(
          { success: false, error: "Too many OTP requests. Please wait before trying again." },
          429,
          corsHeaders,
        );
      }

      // Never trust client-chosen OTP: generate CSPRNG 6-digit OTP server-side
      const issuedOtp = isServiceRole && emailData.otp ? emailData.otp : generateSecureOtp();

      // Invalidate previous active OTPs for this email
      await supabaseAdmin
        .from("otp_verifications")
        .update({ verified: true })
        .eq("email", cleanRecipient)
        .eq("verified", false);

      const { error: insertOtpErr } = await supabaseAdmin.from("otp_verifications").insert({
        email: cleanRecipient,
        otp: issuedOtp,
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        verified: false,
      });

      if (insertOtpErr) {
        logStructured("ERROR", "send-email", requestId, "otp_store_failed");
        return jsonResponse({ success: false, error: "Failed to initialize verification code" }, 500, corsHeaders);
      }

      emailData.otp = issuedOtp;
    }

    emailData.name = (emailData.name || "User").trim().slice(0, 100);
    const { subject, html } = getEmailTemplate(emailData.type, emailData);

    const client = new SmtpClient();
    const sendPromise = (async () => {
      try {
        await client.connectTLS({
          hostname: "smtp.gmail.com",
          port: 465,
          username: GMAIL_USER,
          password: GMAIL_APP_PASSWORD,
        });
        await client.send({
          from: `LabLink System <${GMAIL_USER}>`,
          to: cleanRecipient,
          subject,
          content: "Please view this email in an HTML-compatible email client.",
          html,
        });
      } finally {
        try {
          await client.close();
        } catch {
          // ignore close errors
        }
      }
    })();

    await Promise.race([
      sendPromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("SMTP connection timed out")), 15_000),
      ),
    ]);

    logStructured("INFO", "send-email", requestId, "email_sent", {
      type: emailData.type,
      actor: isServiceRole ? "service_role" : isAnon ? "anon" : authUser?.id,
    });

    return jsonResponse(
      { success: true, message: "Email sent successfully" },
      200,
      corsHeaders,
    );
  } catch (error: any) {
    logStructured("ERROR", "send-email", requestId, "send_failed", {
      reason: error?.message || "unknown",
    });
    return jsonResponse(
      { success: false, error: "Failed to send email. Please try again shortly." },
      500,
      corsHeaders,
    );
  }
};

serve(handler);
