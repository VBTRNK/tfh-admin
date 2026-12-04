"use server";

import { revalidatePath } from "next/cache";
import { requireAdminAction } from "@/lib/auth/gate";
import { parseEurosToCents, parsePositiveInt } from "@/lib/format";
import type { ActionState } from "./auth";

export async function updateSettingsAction(
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const gate = await requireAdminAction();
  if (!gate.ok) {
    return { error: gate.error };
  }

  const defaultFeeCents = parseEurosToCents(String(formData.get("default_fee") ?? ""));
  if (defaultFeeCents === null) {
    return { error: "Enter a valid default fee in euros (for example 3.00)." };
  }

  const mondayCapacity = parsePositiveInt(String(formData.get("monday_capacity") ?? ""), 1, 200);
  if (mondayCapacity === null) {
    return { error: "Monday capacity must be a whole number from 1 to 200." };
  }

  const fridayCapacity = parsePositiveInt(String(formData.get("friday_capacity") ?? ""), 1, 200);
  if (fridayCapacity === null) {
    return { error: "Friday capacity must be a whole number from 1 to 200." };
  }

  const fridayCapacityProvisional = formData.get("friday_capacity_provisional") === "on";
  const timezone = String(formData.get("timezone") ?? "").trim();
  if (!timezone || timezone.length > 64) {
    return { error: "Enter a valid timezone (for example Europe/Amsterdam)." };
  }

  const paymentUrlRaw = String(formData.get("payment_url") ?? "").trim();
  const paymentUrl = paymentUrlRaw === "" ? null : paymentUrlRaw;
  if (paymentUrl !== null && !/^https:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/.test(paymentUrl)) {
    return { error: "Payment URL must start with https:// and include a valid domain." };
  }

  const { error } = await gate.supabase.schema("tfh_admin").rpc("update_settings", {
    p_default_fee_cents: defaultFeeCents,
    p_monday_capacity: mondayCapacity,
    p_friday_capacity: fridayCapacity,
    p_friday_capacity_provisional: fridayCapacityProvisional,
    p_timezone: timezone,
    p_payment_url: paymentUrl,
  });

  if (error) {
    if (error.code === "42501") {
      return { error: "Access denied." };
    }
    if (error.code === "22023") {
      return { error: "Check the timezone and payment URL values and try again." };
    }
    return { error: "Could not save settings." };
  }

  revalidatePath("/settings");
  revalidatePath("/");
  return { success: "Settings saved." };
}
