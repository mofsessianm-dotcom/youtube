import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "TBBE Studio",
  description: "Production dashboard for The Business Behind Everything",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <Link href="/episodes" className="brand">
            TBBE Studio
          </Link>
          <nav>
            <Link href="/episodes">Episodes</Link>
            <a href="/admin/queues">Queues</a>
          </nav>
        </header>
        <main className="page">{children}</main>
      </body>
    </html>
  );
}
