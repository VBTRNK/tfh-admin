import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy, createNonce } from "@/lib/csp";

describe("Content-Security-Policy", () => {
  it("pins the production policy (browser never calls Supabase directly)", () => {
    expect(buildContentSecurityPolicy({ nonce: "abc123", isDevelopment: false })).toBe(
      [
        "default-src 'self'",
        "script-src 'self' 'nonce-abc123' 'strict-dynamic'",
        "style-src 'self' 'nonce-abc123'",
        "connect-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "upgrade-insecure-requests",
      ].join("; "),
    );
  });

  it("pins the development policy", () => {
    expect(buildContentSecurityPolicy({ nonce: "abc123", isDevelopment: true })).toBe(
      [
        "default-src 'self'",
        "script-src 'self' 'nonce-abc123' 'strict-dynamic' 'unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        "connect-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join("; "),
    );
  });

  it("allows no unsafe source, wildcard, external origin or http: scheme in production", () => {
    const policy = buildContentSecurityPolicy({ nonce: "n", isDevelopment: false });
    expect(policy).not.toMatch(/unsafe-|\*|https?:\/\//);
  });

  it("never contains a comma, which would read as a second policy", () => {
    for (const isDevelopment of [false, true]) {
      expect(buildContentSecurityPolicy({ nonce: createNonce(), isDevelopment })).not.toContain(
        ",",
      );
    }
  });

  it("makes a fresh 128-bit base64 nonce each time", () => {
    const nonces = new Set(Array.from({ length: 100 }, () => createNonce()));
    expect(nonces.size).toBe(100);
    for (const nonce of nonces) expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});

describe("vercel.json", () => {
  type HeaderRule = { source: string; headers: { key: string; value: string }[] };
  const config = JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, "../../vercel.json"), "utf8"),
  ) as { headers: HeaderRule[] };
  const keys = config.headers.flatMap((rule) => rule.headers.map((h) => h.key.toLowerCase()));

  it("sets no CSP, so the proxy's is the only one", () => {
    expect(keys).not.toContain("content-security-policy");
    expect(keys).not.toContain("content-security-policy-report-only");
  });

  it("keeps the other security headers", () => {
    expect(keys).toEqual(
      expect.arrayContaining([
        "x-content-type-options",
        "referrer-policy",
        "permissions-policy",
        "strict-transport-security",
      ]),
    );
  });
});
