import Link from "next/link";
import type { ReactNode } from "react";
import { signOutAction } from "@/app/actions/auth";

type Section = "sessions" | "players" | "settings";

export function AdminShell({ current, children }: { current: Section; children: ReactNode }) {
  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-inner">
          <Link href="/" className="brand">
            TFH Admin
          </Link>
          <nav aria-label="Primary" className="nav">
            <Link
              href="/"
              aria-current={current === "sessions" ? "page" : undefined}
              className={current === "sessions" ? "nav-link nav-link-active" : "nav-link"}
            >
              Sessions
            </Link>
            <Link
              href="/players"
              aria-current={current === "players" ? "page" : undefined}
              className={current === "players" ? "nav-link nav-link-active" : "nav-link"}
            >
              Players
            </Link>
            <Link
              href="/settings"
              aria-current={current === "settings" ? "page" : undefined}
              className={current === "settings" ? "nav-link nav-link-active" : "nav-link"}
            >
              Settings
            </Link>
            <form action={signOutAction} className="inline-form">
              <button type="submit" className="button-secondary">
                Sign out
              </button>
            </form>
          </nav>
        </div>
      </header>
      <main className="page">{children}</main>
    </div>
  );
}
