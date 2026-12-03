import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { connection } from "next/server";
import "./globals.css";

export const metadata: Metadata = {
  title: "TFH Admin",
  description: "Attendance and payments admin for a weekly football group.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Render per request so every page gets the request's CSP nonce.
  await connection();

  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
