import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  getCorsHeaders,
  jsonResponse,
  handleHealthz,
  logStructured,
} from "../_shared/security.ts";

const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODELS = [
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
  "allam-2-7b",
];
const MAX_MESSAGES = 25;
const MAX_MESSAGE_CHARS = 4000;
const REQUEST_TIMEOUT_MS = 20_000;

const handler = async (req: Request): Promise<Response> => {
  const requestId = crypto.randomUUID();
  const corsHeaders = getCorsHeaders(req, "GET, POST, OPTIONS");

  const healthResp = handleHealthz(req, "chat", corsHeaders);
  if (healthResp) return healthResp;

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, corsHeaders);
  }

  try {
    const authHeader =
      req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse(
        { error: "Unauthorized: Missing Authorization header" },
        401,
        corsHeaders,
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (!token || token === supabaseAnonKey) {
      return jsonResponse(
        { error: "Unauthorized: Authenticated user session required" },
        401,
        corsHeaders,
      );
    }

    const supabaseAdmin = createClient(
      supabaseUrl,
      supabaseServiceKey || supabaseAnonKey,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    const { data: userData, error: authError } =
      await supabaseAdmin.auth.getUser(token);
    if (authError || !userData?.user) {
      logStructured("WARN", "chat", requestId, "invalid_token");
      return jsonResponse(
        { error: "Unauthorized: Invalid or expired session" },
        401,
        corsHeaders,
      );
    }

    const GROQ_API_KEY = Deno.env.get("GROQ_API_KEY");
    if (!GROQ_API_KEY) {
      return jsonResponse(
        { error: "AI assistant service is temporarily unavailable." },
        503,
        corsHeaders,
      );
    }

    const body = await req.json();
    const { messages, stream = false } = body || {};
    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return jsonResponse({ error: "Invalid messages payload" }, 400, corsHeaders);
    }
    if (messages.length > MAX_MESSAGES) {
      return jsonResponse(
        { error: `Too many messages (max ${MAX_MESSAGES})` },
        400,
        corsHeaders,
      );
    }

    const validatedMessages = [];
    for (const msg of messages) {
      if (
        !msg ||
        typeof msg.content !== "string" ||
        !["user", "assistant", "system"].includes(msg.role)
      ) {
        return jsonResponse(
          { error: "Malformed message item" },
          400,
          corsHeaders,
        );
      }
      if (msg.content.length > MAX_MESSAGE_CHARS) {
        return jsonResponse(
          { error: `Message exceeds ${MAX_MESSAGE_CHARS} character limit` },
          400,
          corsHeaders,
        );
      }
      validatedMessages.push({
        role: msg.role,
        content: msg.content,
      });
    }

    let lastStatus = 502;
    for (const model of GROQ_MODELS) {
      try {
        const groqResponse = await fetch(GROQ_ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${GROQ_API_KEY}`,
          },
          body: JSON.stringify({
            model,
            messages: validatedMessages,
            max_tokens: 1200,
            temperature: 0.4,
            top_p: 0.9,
            stream: Boolean(stream),
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (!groqResponse.ok) {
          lastStatus = groqResponse.status;
          logStructured("WARN", "chat", requestId, "model_fallback", {
            model,
            upstreamStatus: lastStatus,
          });
          continue;
        }

        if (stream) {
          return new Response(groqResponse.body, {
            headers: {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
              ...corsHeaders,
            },
          });
        }

        const data = await groqResponse.json();
        const content = data.choices?.[0]?.message?.content || "";

        logStructured("INFO", "chat", requestId, "chat_success", {
          userId: userData.user.id,
          model,
        });
        return jsonResponse({ content }, 200, corsHeaders);
      } catch (fetchErr: any) {
        logStructured("WARN", "chat", requestId, "upstream_fetch_error", {
          model,
          reason: fetchErr?.name || "error",
        });
      }
    }

    return jsonResponse(
      { error: "AI assistant upstream failed across fallback models" },
      lastStatus,
      corsHeaders,
    );
  } catch (err: any) {
    logStructured("ERROR", "chat", requestId, "unhandled_error", {
      reason: err?.message || "unknown",
    });
    return jsonResponse(
      { error: "Internal server error" },
      500,
      corsHeaders,
    );
  }
};

serve(handler);
