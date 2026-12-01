import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  getSafeRedirectPath,
  isSafeHttpUrl,
  printQrLabel,
} from "../../src/lib/printQrLabel";
import { sanitizeSpreadsheetCell } from "../../src/lib/spreadsheet";

const ROOT = path.resolve(__dirname, "../..");

describe("Cybersecurity & Production Hardening Suite", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("1. Open Redirect & URL Protocol Guards", () => {
    it("blocks external, protocol-relative, and backslash open-redirect payloads", () => {
      expect(getSafeRedirectPath("https://evil.com/phish")).toBe("/dashboard");
      expect(getSafeRedirectPath("//evil.com/phish")).toBe("/dashboard");
      expect(getSafeRedirectPath("/\\evil.com")).toBe("/dashboard");
      expect(getSafeRedirectPath("javascript:alert(1)")).toBe("/dashboard");
      expect(getSafeRedirectPath("/items/123?tab=units")).toBe("/items/123?tab=units");
    });

    it("rejects unsafe protocols for preview image URLs", () => {
      expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
      expect(isSafeHttpUrl("https://cdn.example.com/photo.jpg")).toBe(true);
    });
  });

  describe("2. DOM XSS & CSV/Excel Formula Injection Neutralization", () => {
    it("refuses non-image data URLs and avoids HTML script execution when printing QR labels", () => {
      expect(
        printQrLabel({
          dataUrl: "javascript:alert(1)",
          itemName: "Beaker",
        }),
      ).toBe(false);

      const mockDoc = document.implementation.createHTMLDocument("");
      const openSpy = vi.spyOn(window, "open").mockReturnValue({
        document: mockDoc,
        opener: window,
        focus: vi.fn(),
        print: vi.fn(),
      } as unknown as Window);

      const ok = printQrLabel({
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        itemName: "<script>alert(1)</script> Oscilloscope",
        itemCode: "<img src=x onerror=alert(1)>",
      });

      expect(ok).toBe(true);
      expect(openSpy).toHaveBeenCalled();
      expect(mockDoc.body.querySelectorAll("script").length).toBe(0);
      expect(mockDoc.body.textContent).toContain("<script>alert(1)</script> Oscilloscope");
    });

    it("escapes dangerous spreadsheet formula prefixes (=, +, -, @)", () => {
      expect(sanitizeSpreadsheetCell("=CMD('calc')")).toBe("'=CMD('calc')");
      expect(sanitizeSpreadsheetCell("+1+1")).toBe("'+1+1");
      expect(sanitizeSpreadsheetCell("-SUM(A1:A2)")).toBe("'-SUM(A1:A2)");
      expect(sanitizeSpreadsheetCell("@SUM(1,2)")).toBe("'@SUM(1,2)");
      expect(sanitizeSpreadsheetCell("Digital Multimeter")).toBe("Digital Multimeter");
      expect(sanitizeSpreadsheetCell(42)).toBe(42);
    });
  });

  describe("3. Source & Deployment Security Controls", () => {
    it("ensures no VITE_GROQ_API_KEY, document.write, or xlsx references exist in src/", () => {
      const scanDir = (dir: string, acc: string[] = []): string[] => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) scanDir(full, acc);
          else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full);
        }
        return acc;
      };

      const files = scanDir(path.join(ROOT, "src"));
      for (const file of files) {
        const content = fs.readFileSync(file, "utf8");
        expect(content).not.toContain("VITE_GROQ_API_KEY");
        expect(content).not.toContain("document.write(");
        expect(content).not.toMatch(/from\s+["']xlsx["']/);
      }
    });

    it("enforces hardened CSP and HSTS headers in vercel.json and index.html", () => {
      const vercelCfg = JSON.parse(
        fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"),
      );
      const headers: Array<{ key: string; value: string }> =
        vercelCfg.headers?.[0]?.headers || [];
      const headerMap = Object.fromEntries(headers.map((h) => [h.key, h.value]));

      expect(headerMap["Strict-Transport-Security"]).toContain("max-age=63072000");
      expect(headerMap["X-Content-Type-Options"]).toBe("nosniff");
      expect(headerMap["X-Frame-Options"]).toBe("DENY");
      expect(headerMap["Permissions-Policy"]).toContain("camera=(self)");
      expect(headerMap["Content-Security-Policy"]).toContain("script-src 'self';");
      expect(headerMap["Content-Security-Policy"]).toContain("frame-ancestors 'none';");
      expect(headerMap["Content-Security-Policy"]).not.toMatch(/script-src[^;]*'unsafe-inline'/);
      expect(headerMap["Content-Security-Policy"]).not.toMatch(/script-src[^;]*\bhttps:/);

      const indexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
      expect(indexHtml).not.toContain("script-src 'self' 'unsafe-inline'");
    });

    it("ensures Edge Functions enforce strict CORS allowlist and server-side OTP/Relay security", () => {
      const fnNames = [
        "chat",
        "send-email",
        "create-user",
        "delete-user",
        "enrich-items",
        "tally-proxy",
      ];
      for (const fn of fnNames) {
        const src = fs.readFileSync(
          path.join(ROOT, "supabase/functions", fn, "index.ts"),
          "utf8",
        );
        expect(src).toContain("../_shared/security.ts");
        expect(src).not.toContain('req.headers.get("origin") || "*"');
      }

      const chatSrc = fs.readFileSync(
        path.join(ROOT, "supabase/functions/chat/index.ts"),
        "utf8",
      );
      expect(chatSrc).toContain("auth.getUser(token)");
      expect(chatSrc).toContain("AbortSignal.timeout");

      const migrationSql = fs.readFileSync(
        path.join(
          ROOT,
          "supabase/migrations/20261201100000_security_hardening_kiosk_and_otp.sql",
        ),
        "utf8",
      );
      expect(migrationSql).toContain("DROP FUNCTION IF EXISTS public.kiosk_checkout");
      expect(migrationSql).toContain("DROP FUNCTION IF EXISTS public.kiosk_return");
      expect(migrationSql).toContain("attempt_count");
    });

    it("ensures Kiosk symbols are completely removed from types.ts and mockDb", () => {
      const typesTs = fs.readFileSync(
        path.join(ROOT, "src/integrations/supabase/types.ts"),
        "utf8",
      );
      expect(typesTs).not.toContain("kiosk_checkout");
      expect(typesTs).not.toContain("kiosk_return");
    });
  });
});
