import { describe, expect, it } from "vitest";
import {
  formatEuroInput,
  formatEuros,
  normalizeSearch,
  parseEurosToCents,
  parsePositiveInt,
  todayInTimeZone,
  validatePasswordChange,
} from "@/lib/format";

describe("format and validation helpers", () => {
  it("formats integer cents cleanly", () => {
    expect(formatEuros(300)).toBe("€3.00");
    expect(formatEuros(5)).toBe("€0.05");
    expect(formatEuros(-450)).toBe("-€4.50");
    expect(formatEuroInput(300)).toBe("3.00");
    expect(formatEuroInput(350)).toBe("3.50");
  });

  it("parses euro strings into integer cents without float drift", () => {
    expect(parseEurosToCents("3")).toBe(300);
    expect(parseEurosToCents("3.00")).toBe(300);
    expect(parseEurosToCents("3,5")).toBe(350);
    expect(parseEurosToCents("€ 19.99")).toBe(1999);
    expect(parseEurosToCents("0.01")).toBe(1);
    expect(parseEurosToCents("1000.00")).toBe(100000);

    expect(parseEurosToCents("0")).toBeNull();
    expect(parseEurosToCents("-3.00")).toBeNull();
    expect(parseEurosToCents("3.005")).toBeNull();
    expect(parseEurosToCents("1000.01")).toBeNull();
    expect(parseEurosToCents("abc")).toBeNull();
  });

  it("parses bounded positive integers", () => {
    expect(parsePositiveInt("18", 1, 200)).toBe(18);
    expect(parsePositiveInt("0", 1, 200)).toBeNull();
    expect(parsePositiveInt("201", 1, 200)).toBeNull();
    expect(parsePositiveInt("18.5", 1, 200)).toBeNull();
  });

  it("normalizes search input", () => {
    expect(normalizeSearch("  Mila   de   Vries  ")).toBe("mila de vries");
  });

  it("formats today in Europe/Amsterdam", () => {
    // 2026-12-03 23:30 UTC is 2026-12-04 00:30 in Europe/Amsterdam (CET, UTC+1).
    expect(todayInTimeZone("Europe/Amsterdam", new Date("2026-12-03T23:30:00Z"))).toBe(
      "2026-12-04",
    );
  });

  it("validates password changes", () => {
    expect(validatePasswordChange("", "long-password-123", "long-password-123")).toMatch(
      /current password/i,
    );
    expect(validatePasswordChange("old-pass-1234", "short", "short")).toMatch(/at least 12/i);
    expect(validatePasswordChange("old-pass-1234", "long-password-123", "mismatch-12345")).toMatch(
      /do not match/i,
    );
    expect(
      validatePasswordChange("same-password-12", "same-password-12", "same-password-12"),
    ).toMatch(/different/i);
    expect(
      validatePasswordChange("old-pass-1234", "new-strong-password-12", "new-strong-password-12"),
    ).toBeNull();
  });
});
