"use client";

import { useActionState, useState } from "react";
import { signInAction, type ActionState } from "@/app/actions/auth";

const INITIAL: ActionState = {};

export function LoginForm() {
  const [state, action, pending] = useActionState(signInAction, INITIAL);
  const [email, setEmail] = useState("");

  return (
    <form action={action} className="card form-stack">
      <div className="field">
        <label htmlFor="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
          disabled={pending}
        />
      </div>
      <div className="field">
        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          disabled={pending}
        />
      </div>
      {state.error ? (
        <p role="alert" className="msg-error">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className="button-primary" disabled={pending}>
        {pending ? "Signing in..." : "Sign in"}
      </button>
    </form>
  );
}
