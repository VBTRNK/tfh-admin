import { redirect } from "next/navigation";
import { LoginForm } from "@/components/login-form";
import { NotConfigured } from "@/components/not-configured";
import { getAuthContext } from "@/lib/auth/gate";

export default async function LoginPage() {
  const ctx = await getAuthContext();
  if (ctx.state === "unconfigured") {
    return <NotConfigured />;
  }
  if (ctx.state === "admin") {
    redirect("/");
  }
  if (ctx.state === "denied") {
    redirect("/no-access");
  }

  return (
    <main className="page page-narrow">
      <h1>TFH Admin</h1>
      <p className="muted">Sign in with your dedicated administrator account.</p>
      <LoginForm />
    </main>
  );
}
