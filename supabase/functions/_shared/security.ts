// Shared security, CORS, SSRF, HTML sanitization, and structured telemetry utilities
// for all LabLink Supabase Edge Functions.

const DEFAULT_ALLOWED_ORIGINS = [
  "https://lab-link-ten.vercel.app",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
];

function getAllowedOrigins(): string[] {
  const extra = (Deno.env.get("ALLOWED_ORIGINS") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra]));
}

export function getCorsHeaders(req: Request, methods = "POST, OPTIONS"): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const allowed = getAllowedOrigins();
  const resolvedOrigin = allowed.includes(origin) ? origin : allowed[0];

  return {
    "Access-Control-Allow-Origin": resolvedOrigin,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": methods,
    Vary: "Origin",
    "X-Content-Type-Options": "nosniff",
  };
}

export function jsonResponse(
  body: unknown,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders },
  });
}

export function handleHealthz(
  req: Request,
  serviceName: string,
  corsHeaders: Record<string, string>,
): Response | null {
  const url = new URL(req.url);
  if (
    req.method === "GET" &&
    (url.pathname.endsWith("/healthz") || url.searchParams.get("healthz") === "1")
  ) {
    return jsonResponse(
      {
        status: "ok",
        service: serviceName,
        timestamp: new Date().toISOString(),
      },
      200,
      corsHeaders,
    );
  }
  return null;
}

export function escapeHtml(input: unknown): string {
  return String(input ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function sanitizeAppUrl(
  candidate: string | undefined,
  fallback = "https://lab-link-ten.vercel.app/auth",
): string {
  if (!candidate || typeof candidate !== "string") return fallback;
  try {
    const parsed = new URL(candidate);
    const allowedHosts = new Set([
      "lab-link-ten.vercel.app",
      "localhost",
      "127.0.0.1",
    ]);
    const extraOrigins = getAllowedOrigins();
    for (const orig of extraOrigins) {
      try {
        allowedHosts.add(new URL(orig).hostname);
      } catch {
        // ignore invalid env entry
      }
    }
    if (
      (parsed.protocol === "https:" ||
        (parsed.protocol === "http:" &&
          (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"))) &&
      allowedHosts.has(parsed.hostname.toLowerCase())
    ) {
      return parsed.toString();
    }
  } catch {
    // fall through to safe default
  }
  return fallback;
}

export function validateExternalHttpsTarget(rawUrl: string): {
  ok: boolean;
  url?: URL;
  error?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Invalid target URL format." };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Relay target must use HTTPS (TLS) in cloud Edge Functions.",
    };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return { ok: false, error: "Prohibited internal or loopback relay host." };
  }

  // Block raw private/link-local/loopback IPv4 literals
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return { ok: false, error: "Prohibited private or link-local IP address." };
    }
  }

  return { ok: true, url: parsed };
}

export function logStructured(
  level: "INFO" | "WARN" | "ERROR",
  service: string,
  requestId: string,
  event: string,
  meta: Record<string, unknown> = {},
): void {
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      service,
      requestId,
      event,
      ...meta,
    }),
  );
}
