"use client";

import { useActionState } from "react";
import { changePasswordAction, type ActionState } from "@/app/actions/auth";
import { MIN_PASSWORD_LENGTH } from "@/lib/format";

const INITIAL: ActionState = {};

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, INITIAL);

  return (
    <form action={action} className="form-stack">
      <div className="field">
        <label htmlFor="current_password">Current password</label>
        <input
          id="current_password"
          name="current_password"
          type="password"
          autoComplete="current-password"
          required
          disabled={pending}
        />
      </div>
      <div className="field">
        <label htmlFor="new_password">
          New password (at least {MIN_PASSWORD_LENGTH} characters)
        </label>
        <input
          id="new_password"
          name="new_password"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          required
          disabled={pending}
        />
      </div>
      <div className="field">
        <label htmlFor="confirm_password">Confirm new password</label>
        <input
          id="confirm_password"
          name="confirm_password"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          required
          disabled={pending}
        />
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
      <button type="submit" className="button-secondary" disabled={pending}>
        {pending ? "Updating..." : "Change password"}
      </button>
    </form>
  );
}
