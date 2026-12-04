import { AdminShell } from "@/components/admin-shell";
import { ChangePasswordForm } from "@/components/change-password-form";
import { NotConfigured } from "@/components/not-configured";
import { SettingsForm, type SettingsRecord } from "@/components/settings-form";
import { requireAdminPage } from "@/lib/auth/gate";
import { formatUtcTimestamp } from "@/lib/format";

export default async function SettingsPage() {
  const ctx = await requireAdminPage();
  if (!ctx) {
    return <NotConfigured />;
  }

  const { data: settingsData, error: settingsError } = await ctx.supabase
    .schema("tfh_admin")
    .from("settings")
    .select(
      "default_fee_cents, monday_capacity, friday_capacity, friday_capacity_provisional, timezone, payment_url",
    )
    .maybeSingle<SettingsRecord>();

  return (
    <AdminShell current="settings">
      <h1>Settings</h1>

      {settingsError || !settingsData ? (
        <p role="alert" className="msg-error">
          Could not load settings.
        </p>
      ) : (
        <SettingsForm settings={settingsData} />
      )}

      <section className="card stack">
        <h2>Your access</h2>
        <dl className="meta-list">
          <div>
            <dt>Status</dt>
            <dd>{ctx.access.status}</dd>
          </div>
          <div>
            <dt>Granted</dt>
            <dd>{formatUtcTimestamp(ctx.access.granted_at)}</dd>
          </div>
        </dl>
        <p className="muted">
          Admin grants are managed by the technical owner outside the application.
        </p>
      </section>

      <section className="card stack">
        <h2>Change password</h2>
        <ChangePasswordForm />
      </section>
    </AdminShell>
  );
}
