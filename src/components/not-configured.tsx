export function NotConfigured() {
  return (
    <main className="page">
      <h1>TFH Admin</h1>
      <p>Not configured.</p>
      <p className="muted">
        Supabase environment variables are not set for this deployment (previews have no database
        access).
      </p>
    </main>
  );
}
