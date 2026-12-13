export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

export function formatEuros(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}€${whole}.${frac}`;
}

// Display rule (ADR-009): amounts are shown from the group's point of view and
// always labelled. A charge reads "charged €3.00", a reversal "reversed −€3.00"
// (a true minus sign), a session's sum "session total €57.00".
const MINUS = "−";

export function formatSignedEuros(cents: number): string {
  if (cents < 0) return `${MINUS}${formatEuros(-cents)}`;
  return formatEuros(cents);
}

export function formatCharged(cents: number): string {
  return `charged ${formatEuros(Math.abs(cents))}`;
}

export function formatReversed(cents: number): string {
  return `reversed ${MINUS}${formatEuros(Math.abs(cents))}`;
}

export function formatSessionTotal(cents: number): string {
  return `session total ${formatSignedEuros(cents)}`;
}

// A ledger row's stored amount is signed from the player's balance (a charge is
// negative). This returns the labelled group-view text for one charge row.
export function formatLedgerAmount(entryType: string, amountCents: number): string {
  if (entryType === "charge") return formatCharged(amountCents);
  if (entryType === "charge_reversal") return formatReversed(amountCents);
  return formatSignedEuros(amountCents);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "2026-11-30" -> "Mon 30 Nov 2026". Session dates are calendar dates, so this
// reads the ISO parts directly instead of going through a time zone.
export function formatSessionDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const [, y, m, d] = match;
  const weekday = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))).getUTCDay();
  return `${WEEKDAYS[weekday]} ${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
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
