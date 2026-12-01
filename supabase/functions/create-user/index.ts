import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  getCorsHeaders,
  jsonResponse,
  handleHealthz,
  isValidUuid,
  logStructured,
} from "../_shared/security.ts";

const VALID_ROLES = new Set(["admin", "staff", "technician", "student"]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface CreateUserRequest {
  email: string;
  password: string;
  full_name: string;
  phone?: string;
  address?: string;
  role: "admin" | "staff" | "technician" | "student";
  department_id?: string;
  staff_id?: string;
  college_name?: string;
  additional_info?: string;
}

const handler = async (req: Request): Promise<Response> => {
  const requestId = crypto.randomUUID();
  const corsHeaders = getCorsHeaders(req, "GET, POST, OPTIONS");

  const healthResp = handleHealthz(req, "create-user", corsHeaders);
  if (healthResp) return healthResp;

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Method not allowed" }, 405, corsHeaders);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !supabaseServiceKey) {
      return jsonResponse({ success: false, error: "Server configuration error" }, 500, corsHeaders);
    }

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const authHeader = req.headers.get("authorization");
    if (!authHeader) {
      return jsonResponse({ success: false, error: "Authorization required" }, 401, corsHeaders);
    }

    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const {
      data: { user: requestingUser },
      error: authError,
    } = await supabaseAdmin.auth.getUser(token);

    if (authError || !requestingUser) {
      return jsonResponse({ success: false, error: "Invalid or expired token" }, 401, corsHeaders);
    }

    const { data: roleData } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", requestingUser.id)
      .single();

    if (!roleData || roleData.role !== "admin") {
      return jsonResponse({ success: false, error: "Only admins can create users" }, 403, corsHeaders);
    }

    const userData: CreateUserRequest = await req.json();
    const cleanEmail = (userData.email || "").trim().toLowerCase();
    const cleanName = (userData.full_name || "").trim();

    if (!cleanEmail || !EMAIL_REGEX.test(cleanEmail) || !userData.password || !cleanName) {
      return jsonResponse(
        { success: false, error: "Valid email, password, and full name are required" },
        400,
        corsHeaders,
      );
    }
    if (userData.password.length < 8) {
      return jsonResponse(
        { success: false, error: "Password must be at least 8 characters" },
        400,
        corsHeaders,
      );
    }
    if (userData.role && !VALID_ROLES.has(userData.role)) {
      return jsonResponse({ success: false, error: "Invalid user role" }, 400, corsHeaders);
    }
    if (userData.department_id && !isValidUuid(userData.department_id)) {
      return jsonResponse({ success: false, error: "Invalid department ID" }, 400, corsHeaders);
    }

    logStructured("INFO", "create-user", requestId, "creating_user", {
      adminId: requestingUser.id,
      role: userData.role,
    });

    const { data: newUser, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email: cleanEmail,
      password: userData.password,
      email_confirm: true,
      user_metadata: {
        full_name: cleanName.slice(0, 120),
        phone: userData.phone?.trim().slice(0, 30) || null,
        staff_id: userData.staff_id?.trim().slice(0, 50) || null,
      },
    });

    if (createError) {
      console.error("Create user error:", createError.message);
      return new Response(
        JSON.stringify({ success: false, error: createError.message }),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    if (!newUser.user) {
      return new Response(
        JSON.stringify({ success: false, error: "User creation failed" }),
        { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    const userId = newUser.user.id;
    console.log("User created:", userId);

    // Poll for trigger creation with retry loop
    let profileFound = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      const { data: profile } = await supabaseAdmin
        .from("profiles")
        .select("id")
        .eq("id", userId)
        .maybeSingle();

      if (profile) {
        profileFound = true;
        break;
      }
      await new Promise(r => setTimeout(r, 100));
    }

    // Update profile
    const profilePayload = {
      staff_id: userData.staff_id || null,
      phone: userData.phone || null,
      address: userData.address || null,
      college_name: userData.college_name || null,
      is_active: true,
      is_verified: true,
    };

    if (profileFound) {
      await supabaseAdmin
        .from("profiles")
        .update(profilePayload)
        .eq("id", userId);
    } else {
      await supabaseAdmin
        .from("profiles")
        .upsert({ id: userId, full_name: userData.full_name, ...profilePayload });
    }

    // Update or insert role
    if (userData.role) {
      const { data: existingRole } = await supabaseAdmin
        .from("user_roles")
        .select("id")
        .eq("user_id", userId)
        .maybeSingle();

      if (existingRole) {
        await supabaseAdmin
          .from("user_roles")
          .update({ role: userData.role })
          .eq("user_id", userId);
      } else {
        await supabaseAdmin
          .from("user_roles")
          .insert({ user_id: userId, role: userData.role });
      }
    }

    // Link department
    if (userData.department_id) {
      await supabaseAdmin
        .from("user_departments")
        .insert({ user_id: userId, department_id: userData.department_id });
    }

    if (userData.role === "staff" || userData.role === "technician" || userData.role === "admin") {
      try {
        await fetch(`${supabaseUrl}/functions/v1/send-email`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${supabaseServiceKey}`,
          },
          body: JSON.stringify({
            type: "welcome_staff",
            to: cleanEmail,
            name: cleanName,
            email: cleanEmail,
            password: userData.password,
            role: userData.role.charAt(0).toUpperCase() + userData.role.slice(1),
          }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (emailError: any) {
        logStructured("WARN", "create-user", requestId, "welcome_email_failed", {
          reason: emailError?.message || "unknown",
        });
      }
    }

    console.log("=== User creation complete ===");

    return new Response(
      JSON.stringify({ 
        success: true, 
        user: { id: userId, email: newUser.user.email },
        message: "User created successfully. Welcome email sent."
      }),
      { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );
  } catch (error: any) {
    console.error("Unexpected error:", error.message);
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );
  }
};

serve(handler);
