import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SUPABASE_ORIGIN,
  buildContentSecurityPolicy,
  createNonce,
  supabaseOrigin,
} from "@/lib/csp";

describe("Content-Security-Policy", () => {
  it("pins the production policy", () => {
    expect(
      buildContentSecurityPolicy({ nonce: "abc123", isDevelopment: false, supabaseUrl: undefined }),
    ).toBe(
      [
        "default-src 'self'",
        "script-src 'self' 'nonce-abc123' 'strict-dynamic'",
        "style-src 'self' 'nonce-abc123'",
        "connect-src 'self' https://cfkdtgjmqpgpatbvfxau.supabase.co",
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
    expect(
      buildContentSecurityPolicy({
        nonce: "abc123",
        isDevelopment: true,
        supabaseUrl: "http://127.0.0.1:54421",
      }),
    ).toBe(
      [
        "default-src 'self'",
        "script-src 'self' 'nonce-abc123' 'strict-dynamic' 'unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        "connect-src 'self' http://127.0.0.1:54421",
        "img-src 'self' data:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join("; "),
    );
  });

  it("allows no unsafe source, wildcard or http: scheme in production", () => {
    const policy = buildContentSecurityPolicy({
      nonce: "n",
      isDevelopment: false,
      supabaseUrl: "https://example.supabase.co",
    });
    expect(policy).not.toMatch(/unsafe-|\*|\bhttp:|\bhttps:(?!\/\/)/);
  });

  const connectSrc = (supabaseUrl: string | undefined, isDevelopment = false) =>
    buildContentSecurityPolicy({ nonce: "n", isDevelopment, supabaseUrl })
      .split("; ")
      .find((directive) => directive.startsWith("connect-src "));

  it("keeps a concrete https origin in production, reduced to its origin", () => {
    expect(connectSrc("https://example.supabase.co/rest/v1?x=1")).toBe(
      "connect-src 'self' https://example.supabase.co",
    );
    expect(connectSrc("https://EXAMPLE.test:8443")).toBe(
      "connect-src 'self' https://example.test:8443",
    );
    expect(connectSrc("https://bücher.example")).toBe(
      "connect-src 'self' https://xn--bcher-kva.example",
    );
  });

  it.each([
    undefined,
    "",
    "not a url",
    "javascript:alert(1)",
    "data:text/plain,x",
    "http://example.supabase.co",
    "http://127.0.0.1:54421",
    "https://*.example.test",
    "https://*",
    "https://a;b.example.test",
    "https://a%3Bb.example.test",
    "https://a,b.example.test",
    "https://a'b.example.test",
    "https://a.example; script-src *",
    "https://user:secret@example.test",
    "https://[::1]:54421",
    "https://-bad.example.test",
    "https://a..b.example.test",
  ])("falls back to the shared project in production for %j", (value) => {
    const policy = buildContentSecurityPolicy({
      nonce: "n",
      isDevelopment: false,
      supabaseUrl: value,
    });
    expect(connectSrc(value)).toBe(`connect-src 'self' ${DEFAULT_SUPABASE_ORIGIN}`);
    expect(policy).not.toMatch(/\*|,|'unsafe-/);
    expect(policy.split("; ")).toHaveLength(11);
  });

  it("allows a plain-http origin only in development", () => {
    expect(connectSrc("http://127.0.0.1:54421", true)).toBe(
      "connect-src 'self' http://127.0.0.1:54421",
    );
    expect(connectSrc("http://localhost:54421", true)).toBe(
      "connect-src 'self' http://localhost:54421",
    );
    expect(connectSrc("https://*.example.test", true)).toBe(
      `connect-src 'self' ${DEFAULT_SUPABASE_ORIGIN}`,
    );
    expect(supabaseOrigin("http://127.0.0.1:54421")).toBe(DEFAULT_SUPABASE_ORIGIN);
  });

  it("never contains a comma, which would read as a second policy", () => {
    for (const isDevelopment of [false, true]) {
      expect(
        buildContentSecurityPolicy({ nonce: createNonce(), isDevelopment, supabaseUrl: undefined }),
      ).not.toContain(",");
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
