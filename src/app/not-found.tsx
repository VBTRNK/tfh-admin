import Link from "next/link";

// Replaces Next.js's built-in 404 page, whose inline styles the production
// CSP blocks (style-src has no 'unsafe-inline').
export default function NotFound() {
  return (
    <main>
      <h1>Page not found</h1>
      <p>
        <Link href="/">Back to TFH Admin</Link>
      </p>
    </main>
  );
}
