"use server";

import { revalidatePath } from "next/cache";
import { requireAdminAction } from "@/lib/auth/gate";
import { parseEurosToCents, parsePositiveInt } from "@/lib/format";
import type { ActionState } from "./auth";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map((part) => Number.parseInt(part, 10));
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

export async function createSessionAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  const sessionDate = String(formData.get("session_date") ?? "").trim();
  if (!isValidIsoDate(sessionDate)) {
    return { error: "Enter a valid session date (YYYY-MM-DD)." };
  }

  const feeRaw = String(formData.get("fee") ?? "").trim();
  let feeCents: number | null = null;
  if (feeRaw !== "") {
    feeCents = parseEurosToCents(feeRaw);
    if (feeCents === null) {
      return { error: "Enter a valid fee in euros (for example 3.00)." };
    }
  }

  const capacityRaw = String(formData.get("capacity") ?? "").trim();
  let capacity: number | null = null;
  if (capacityRaw !== "") {
    capacity = parsePositiveInt(capacityRaw, 1, 200);
    if (capacity === null) {
      return { error: "Capacity must be a whole number from 1 to 200." };
    }
  }

  const { error } = await gate.supabase.schema("tfh_admin").rpc("create_session", {
    p_session_date: sessionDate,
    p_fee_cents: feeCents,
    p_capacity: capacity,
  });

  if (error) {
    if (error.code === "23505") {
      return { error: "A session already exists for that date." };
    }
    if (error.code === "42501") {
      return { error: "Access denied." };
    }
    return { error: "Could not create session." };
  }

  revalidatePath("/");
  return { success: `Session created for ${sessionDate}.` };
}
