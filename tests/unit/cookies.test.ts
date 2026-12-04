import { describe, expect, it } from "vitest";
import { hardenAuthCookieOptions, shouldUseSecureCookies } from "@/lib/supabase/cookies";

describe("auth cookie hardening (ADR-003)", () => {
  it("enforces host-only, HttpOnly, SameSite=Lax, and Secure on HTTPS", () => {
    const hardened = hardenAuthCookieOptions(
      {
        domain: ".vibetrunk.com",
        httpOnly: false,
        sameSite: "none",
        secure: false,
        maxAge: 3600,
      },
      true,
    );

    expect("domain" in hardened).toBe(false);
    expect(hardened.httpOnly).toBe(true);
    expect(hardened.sameSite).toBe("lax");
    expect(hardened.secure).toBe(true);
    expect(hardened.path).toBe("/");
    expect(hardened.maxAge).toBe(3600);
  });

  it("still enforces host-only and HttpOnly on local HTTP", () => {
    const hardened = hardenAuthCookieOptions({ domain: "localhost", httpOnly: false }, false);
    expect("domain" in hardened).toBe(false);
    expect(hardened.httpOnly).toBe(true);
    expect(hardened.sameSite).toBe("lax");
    expect(hardened.secure).toBe(false);
  });

  it("enables Secure cookies on Vercel or HTTPS requests", () => {
    expect(shouldUseSecureCookies(null, "http:", true)).toBe(true);
    expect(shouldUseSecureCookies("https", "http:", false)).toBe(true);
    expect(shouldUseSecureCookies("https, http", "http:", false)).toBe(true);
    expect(shouldUseSecureCookies(null, "https:", false)).toBe(true);
    expect(shouldUseSecureCookies("http", "http:", false)).toBe(false);
    expect(shouldUseSecureCookies(null, "http:", false)).toBe(false);
  });
});
