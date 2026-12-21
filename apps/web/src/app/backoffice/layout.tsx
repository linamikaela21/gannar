import type { Metadata } from 'next';
import type { ReactNode } from 'react';

/** Internal tool: never in search results (robots.txt also disallows it). */
export const metadata: Metadata = {
  title: 'Back office — GANNAR',
  robots: { index: false, follow: false },
};

export default function BackofficeLayout({ children }: Readonly<{ children: ReactNode }>) {
  return children;
}
