import { redirect } from "next/navigation";
import { signOutAction } from "@/app/actions/auth";
import { ChangePasswordForm } from "@/components/change-password-form";
import { NotConfigured } from "@/components/not-configured";
import { getAuthContext } from "@/lib/auth/gate";
import { formatUtcTimestamp } from "@/lib/format";

export default async function NoAccessPage() {
  const ctx = await getAuthContext();
  if (ctx.state === "unconfigured") {
    return <NotConfigured />;
  }
  if (ctx.state === "unauthenticated") {
    redirect("/login");
  }
  if (ctx.state === "admin") {
    redirect("/");
  }

  return (
    <main className="page page-narrow stack">
      <h1>No access</h1>
      <div className="card stack">
        <p>You are signed in, but this account does not have an active TFH Admin grant.</p>
        <p className="muted">
          Status: <strong>{ctx.access.status}</strong>
          {ctx.access.revoked_at ? ` (revoked ${formatUtcTimestamp(ctx.access.revoked_at)})` : ""}
        </p>
        <p className="muted">
          Access grants are managed by the technical owner outside the application.
        </p>
        <form action={signOutAction}>
          <button type="submit" className="button-secondary">
            Sign out
          </button>
        </form>
      </div>

      <section className="card stack">
        <h2>Change password</h2>
        <p className="muted">
          If this is a new account with a temporary password, change it here before access is
          granted.
        </p>
        <ChangePasswordForm />
      </section>
    </main>
  );
}
