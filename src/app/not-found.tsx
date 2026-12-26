import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Flourish } from "@/ui/flourish";

export const metadata: Metadata = { title: "Page not found" };

// The 404 page (DESIGN.md §5.16). Rendered per request: a prerendered page
// has no nonce, so the CSP would block its scripts (Decision log "Security
// headers").
export default async function NotFound() {
  await connection();
  return (
    <main className="mx-auto w-full max-w-3xl px-4 pt-7 pb-8">
      <h1>Page not found</h1>
      <div className="mt-3.5">
        <Flourish />
      </div>
      <p className="mt-3.5">There is nothing at this address.</p>
      <div className="mt-6.5">
        <Link href="/" className="button-link">
          Back to the start page
        </Link>
      </div>
    </main>
  );
}
