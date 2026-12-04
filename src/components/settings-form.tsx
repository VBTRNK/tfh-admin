"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions/auth";
import { updateSettingsAction } from "@/app/actions/settings";
import { formatEuroInput } from "@/lib/format";

const INITIAL: ActionState = {};

export type SettingsRecord = {
  default_fee_cents: number;
  monday_capacity: number;
  friday_capacity: number;
  friday_capacity_provisional: boolean;
  timezone: string;
  payment_url: string | null;
};

export function SettingsForm({ settings }: { settings: SettingsRecord }) {
  const [state, action, pending] = useActionState(updateSettingsAction, INITIAL);
  const fieldsKey = JSON.stringify(settings);

  return (
    <form action={action} className="card form-stack">
      <h2>Defaults</h2>
      <div key={fieldsKey} className="form-stack">
        <div className="form-row">
          <div className="field">
            <label htmlFor="default_fee">Default session fee (€)</label>
            <input
              id="default_fee"
              name="default_fee"
              type="text"
              inputMode="decimal"
              defaultValue={formatEuroInput(settings.default_fee_cents)}
              required
              disabled={pending}
            />
          </div>
          <div className="field">
            <label htmlFor="monday_capacity">Monday capacity</label>
            <input
              id="monday_capacity"
              name="monday_capacity"
              type="number"
              min={1}
              max={200}
              defaultValue={settings.monday_capacity}
              required
              disabled={pending}
            />
          </div>
          <div className="field">
            <label htmlFor="friday_capacity">Friday capacity</label>
            <input
              id="friday_capacity"
              name="friday_capacity"
              type="number"
              min={1}
              max={200}
              defaultValue={settings.friday_capacity}
              required
              disabled={pending}
            />
          </div>
        </div>

        <label className="checkbox-row">
          <input
            name="friday_capacity_provisional"
            type="checkbox"
            defaultChecked={settings.friday_capacity_provisional}
            disabled={pending}
          />
          <span>Friday capacity is provisional</span>
        </label>

        <div className="field">
          <label htmlFor="timezone">Timezone</label>
          <input
            id="timezone"
            name="timezone"
            type="text"
            defaultValue={settings.timezone}
            maxLength={64}
            required
            disabled={pending}
          />
        </div>

        <div className="field">
          <label htmlFor="payment_url">Shared payment URL (optional, https://)</label>
          <input
            id="payment_url"
            name="payment_url"
            type="url"
            defaultValue={settings.payment_url ?? ""}
            placeholder="https://tikkie.me/..."
            maxLength={2048}
            disabled={pending}
          />
        </div>
      </div>

      {state.error ? (
        <p role="alert" className="msg-error">
          {state.error}
        </p>
      ) : null}
      {state.success ? (
        <p role="status" className="msg-success">
          {state.success}
        </p>
      ) : null}
      <button type="submit" className="button-primary" disabled={pending}>
        {pending ? "Saving..." : "Save settings"}
      </button>
    </form>
  );
}
