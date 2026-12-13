"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions/auth";
import { createSessionAction } from "@/app/actions/sessions";
import { formatEuroInput } from "@/lib/format";

const INITIAL: ActionState = {};

type Props = {
  defaultDate: string;
  defaultFeeCents: number;
  mondayCapacity: number;
  fridayCapacity: number;
  fridayProvisional: boolean;
  startOpen: boolean;
};

export function CreateSessionForm({
  defaultDate,
  defaultFeeCents,
  mondayCapacity,
  fridayCapacity,
  fridayProvisional,
  startOpen,
}: Props) {
  const [state, action, pending] = useActionState(createSessionAction, INITIAL);

  return (
    <details
      className="disclosure disclosure-section"
      open={startOpen || Boolean(state.success || state.error) || undefined}
    >
      <summary>New session</summary>
      <form action={action} className="card form-stack">
        <div className="form-row">
          <div className="field field-full">
            <label htmlFor="session_date">Date</label>
            <input
              id="session_date"
              name="session_date"
              type="date"
              defaultValue={defaultDate}
              required
              disabled={pending}
            />
          </div>
          <div className="field">
            <label htmlFor="fee">Fee (€, optional override)</label>
            <input
              id="fee"
              name="fee"
              type="text"
              inputMode="decimal"
              placeholder={formatEuroInput(defaultFeeCents)}
              disabled={pending}
            />
          </div>
          <div className="field">
            <label htmlFor="capacity">Capacity (optional override)</label>
            <input
              id="capacity"
              name="capacity"
              type="number"
              min={1}
              max={200}
              placeholder={`Mon ${mondayCapacity} / Fri ${fridayCapacity}`}
              disabled={pending}
            />
          </div>
        </div>
        <p className="muted">
          Defaults from settings: €{formatEuroInput(defaultFeeCents)}, Monday {mondayCapacity},
          Friday {fridayCapacity}
          {fridayProvisional ? " (provisional)" : ""}.
        </p>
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
          {pending ? "Creating..." : "Create session"}
        </button>
      </form>
    </details>
  );
}
