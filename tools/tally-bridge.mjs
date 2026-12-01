#!/usr/bin/env node
/**
 * LabLink <-> TallyPrime Local Bridge Daemon
 * -----------------------------------------
 * Run on the Windows/Linux workstation running TallyPrime (default XML port 9000),
 * and expose port 9001 via an encrypted HTTPS tunnel (e.g. `cloudflared tunnel --url http://127.0.0.1:9001`).
 *
 * Security controls:
 * - Binds strictly to 127.0.0.1 (never 0.0.0.0)
 * - Requires TALLY_BRIDGE_TOKEN via constant-time header comparison (X-Tally-Bridge-Token)
 * - Accepts only POST XML payloads up to 512 KB containing <ENVELOPE>
 * - Applies strict 15-second upstream timeout to local TallyPrime
 */

import http from "node:http";
import crypto from "node:crypto";

const LISTEN_HOST = "127.0.0.1";
const LISTEN_PORT = Number.parseInt(process.env.BRIDGE_PORT || "9001", 10);
const TALLY_URL = process.env.TALLY_LOCAL_URL || "http://127.0.0.1:9000";
const BRIDGE_TOKEN = process.env.TALLY_BRIDGE_TOKEN || "";
const MAX_BODY_BYTES = 512 * 1024;
const TIMEOUT_MS = 15_000;

if (!BRIDGE_TOKEN || BRIDGE_TOKEN.length < 16) {
  console.error(
    "[FATAL] TALLY_BRIDGE_TOKEN env var is required (minimum 16 characters) to authenticate relay traffic.",
  );
  process.exit(1);
}

function timingSafeMatch(provided, expected) {
  if (typeof provided !== "string" || provided.length === 0) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method === "GET" && req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, tallyTarget: TALLY_URL }));
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Method Not Allowed" }));
    return;
  }

  const providedToken = req.headers["x-tally-bridge-token"];
  if (!timingSafeMatch(providedToken, BRIDGE_TOKEN)) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }

  const chunks = [];
  let size = 0;

  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "XML payload too large" }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on("end", async () => {
    try {
      const xmlBody = Buffer.concat(chunks).toString("utf8");
      if (!xmlBody.includes("<ENVELOPE>")) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid Tally XML envelope" }));
        return;
      }

      const tallyResp = await fetch(TALLY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/xml" },
        body: xmlBody,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      const responseText = await tallyResp.text();
      res.writeHead(tallyResp.status, { "Content-Type": "application/xml" });
      res.end(responseText);
    } catch (err) {
      const status = err?.name === "TimeoutError" ? 504 : 502;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err?.message || "Failed to reach TallyPrime" }));
    }
  });
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  console.log(
    `[LabLink Tally Bridge] Listening on http://${LISTEN_HOST}:${LISTEN_PORT} -> ${TALLY_URL}`,
  );
});
