import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  getCorsHeaders,
  jsonResponse,
  handleHealthz,
  validateExternalHttpsTarget,
  logStructured,
} from "../_shared/security.ts";

const MAX_XML_BYTES = 512 * 1024; // 512 KB cap per Tally XML envelope
const UPSTREAM_TIMEOUT_MS = 15_000;

interface RelayPayload {
  action: "relay" | "generate_einvoice";
  targetUrl?: string;
  xml?: string;
  eInvoicePayload?: Record<string, unknown>;
}

const handler = async (req: Request): Promise<Response> => {
  const requestId = crypto.randomUUID();
  const corsHeaders = getCorsHeaders(req, "GET, POST, OPTIONS");

  const healthResp = handleHealthz(req, "tally-proxy", corsHeaders);
  if (healthResp) return healthResp;

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Method not allowed" }, 405, corsHeaders);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    if (!supabaseUrl || !supabaseServiceKey) {
      return jsonResponse({ success: false, error: "Server configuration missing" }, 500, corsHeaders);
    }

    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse({ success: false, error: "Authorization required" }, 401, corsHeaders);
    }

    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: userData, error: authError } = await supabaseAdmin.auth.getUser(token);
    if (authError || !userData?.user) {
      return jsonResponse({ success: false, error: "Invalid or expired session" }, 401, corsHeaders);
    }

    const { data: roleRecord } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", userData.user.id)
      .maybeSingle();

    if (!roleRecord || !["admin", "staff"].includes(roleRecord.role)) {
      logStructured("WARN", "tally-proxy", requestId, "forbidden_access", {
        userId: userData.user.id,
        role: roleRecord?.role || "none",
      });
      return jsonResponse(
        { success: false, error: "Forbidden: Staff or Admin privileges required" },
        403,
        corsHeaders,
      );
    }

    const body = (await req.json()) as RelayPayload;
    if (!body || typeof body !== "object") {
      return jsonResponse({ success: false, error: "Invalid request body" }, 400, corsHeaders);
    }

    // Mode 1: Forward TallyPrime XML payload to a TLS-secured bridge endpoint
    if (body.action === "relay") {
      if (!body.targetUrl || typeof body.targetUrl !== "string") {
        return jsonResponse({ success: false, error: "targetUrl is required" }, 400, corsHeaders);
      }
      if (!body.xml || typeof body.xml !== "string" || !body.xml.includes("<ENVELOPE>")) {
        return jsonResponse({ success: false, error: "Valid Tally <ENVELOPE> XML is required" }, 400, corsHeaders);
      }
      if (new TextEncoder().encode(body.xml).length > MAX_XML_BYTES) {
        return jsonResponse({ success: false, error: "XML payload exceeds 512 KB limit" }, 413, corsHeaders);
      }

      const targetCheck = validateExternalHttpsTarget(body.targetUrl);
      if (!targetCheck.ok || !targetCheck.url) {
        logStructured("WARN", "tally-proxy", requestId, "ssrf_blocked", {
          userId: userData.user.id,
          reason: targetCheck.error,
        });
        return jsonResponse({ success: false, error: targetCheck.error }, 400, corsHeaders);
      }

      const headers: Record<string, string> = {
        "Content-Type": "application/xml",
      };
      const bridgeToken = Deno.env.get("TALLY_BRIDGE_TOKEN");
      if (bridgeToken) {
        headers["X-Tally-Bridge-Token"] = bridgeToken;
      }

      const startMs = Date.now();
      const upstreamResp = await fetch(targetCheck.url.toString(), {
        method: "POST",
        headers,
        body: body.xml,
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });

      const responseXml = await upstreamResp.text();
      logStructured("INFO", "tally-proxy", requestId, "tally_relayed", {
        userId: userData.user.id,
        upstreamStatus: upstreamResp.status,
        durationMs: Date.now() - startMs,
      });

      return jsonResponse(
        {
          success: upstreamResp.ok,
          status: upstreamResp.status,
          responseXml,
        },
        upstreamResp.ok ? 200 : 502,
        corsHeaders,
      );
    }

    // Mode 2: Submit NIC v1.1 E-Invoice JSON to configured GSP / IRP API (server-side keys only)
    if (body.action === "generate_einvoice") {
      if (!body.eInvoicePayload || typeof body.eInvoicePayload !== "object") {
        return jsonResponse({ success: false, error: "eInvoicePayload is required" }, 400, corsHeaders);
      }

      const gspIrpUrl = Deno.env.get("GSP_IRP_URL");
      const gspApiKey = Deno.env.get("GSP_API_KEY");
      const gspClientId = Deno.env.get("GSP_CLIENT_ID");
      const gspClientSecret = Deno.env.get("GSP_CLIENT_SECRET");

      if (!gspIrpUrl || !gspApiKey) {
        return jsonResponse(
          {
            success: false,
            configured: false,
            error:
              "Live GSP/IRP credentials (GSP_IRP_URL, GSP_API_KEY) are not configured in Supabase Secrets. Use offline E-Invoice JSON download until provisioned.",
          },
          501,
          corsHeaders,
        );
      }

      const irpTargetCheck = validateExternalHttpsTarget(gspIrpUrl);
      if (!irpTargetCheck.ok || !irpTargetCheck.url) {
        return jsonResponse({ success: false, error: "Invalid GSP_IRP_URL configuration" }, 500, corsHeaders);
      }

      const gspHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        "x-api-key": gspApiKey,
      };
      if (gspClientId) gspHeaders["client_id"] = gspClientId;
      if (gspClientSecret) gspHeaders["client_secret"] = gspClientSecret;

      const irpResp = await fetch(irpTargetCheck.url.toString(), {
        method: "POST",
        headers: gspHeaders,
        body: JSON.stringify(body.eInvoicePayload),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });

      const irpText = await irpResp.text();
      let irpData: unknown = irpText;
      try {
        irpData = JSON.parse(irpText);
      } catch {
        // leave plain text payload
      }

      logStructured("INFO", "tally-proxy", requestId, "gsp_einvoice_submitted", {
        userId: userData.user.id,
        upstreamStatus: irpResp.status,
      });

      return jsonResponse(
        {
          success: irpResp.ok,
          status: irpResp.status,
          data: irpData,
        },
        irpResp.ok ? 200 : 502,
        corsHeaders,
      );
    }

    return jsonResponse({ success: false, error: "Unsupported action" }, 400, corsHeaders);
  } catch (err: any) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    logStructured("ERROR", "tally-proxy", requestId, "handler_error", {
      error: err?.message || "Unknown error",
      isTimeout,
    });
    return jsonResponse(
      {
        success: false,
        error: isTimeout
          ? "Upstream Tally/IRP request timed out after 15s"
          : "Relay execution failed",
      },
      isTimeout ? 504 : 500,
      corsHeaders,
    );
  }
};

serve(handler);
