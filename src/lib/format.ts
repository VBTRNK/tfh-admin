export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

export function formatEuros(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}€${whole}.${frac}`;
}

export function formatEuroInput(cents: number): string {
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, "0");
  return `${whole}.${frac}`;
}

// Parses a positive euro amount string ("3", "3.00", "3,50") into integer cents
// without floating-point arithmetic. Returns null if invalid or out of range.
export function parseEurosToCents(raw: string): number | null {
  const trimmed = raw.trim().replace(/^€\s*/, "");
  const match = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const whole = Number.parseInt(match[1], 10);
  const fracRaw = match[2] ?? "";
  const frac =
    fracRaw.length === 0
      ? 0
      : fracRaw.length === 1
        ? Number.parseInt(fracRaw, 10) * 10
        : Number.parseInt(fracRaw, 10);
  const cents = whole * 100 + frac;
  if (cents < 1 || cents > 100000) {
    return null;
  }
  return cents;
}

export function parsePositiveInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < min || value > max) {
    return null;
  }
  return value;
}

export function normalizeSearch(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function todayInTimeZone(timeZone: string, now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Fall back to Europe/Amsterdam if the configured timezone is somehow unavailable.
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Amsterdam",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function formatUtcTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function validatePasswordChange(
  currentPassword: string,
  newPassword: string,
  confirmPassword: string,
): string | null {
  if (!currentPassword) {
    return "Enter your current password.";
  }
  if (newPassword.length < MIN_PASSWORD_LENGTH) {
    return `New password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    return `New password must be at most ${MAX_PASSWORD_LENGTH} characters.`;
  }
  if (newPassword !== confirmPassword) {
    return "New password and confirmation do not match.";
  }
  if (newPassword === currentPassword) {
    return "New password must be different from your current password.";
  }
  return null;
}
