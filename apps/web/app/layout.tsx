import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'TBBE production',
  description: 'The Business Behind Everything: production pipeline dashboard',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <Link href="/episodes" className="brand">
            The Business Behind Everything
          </Link>
          <nav>
            <Link href="/topics">Topics</Link>
            <Link href="/episodes">Episodes</Link>
            <a href="/admin/queues">Queues</a>
          </nav>
          <span className="local-only" title="No auth yet: bound to 127.0.0.1 only">
            local only
          </span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
