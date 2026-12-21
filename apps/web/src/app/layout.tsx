import type { Metadata, Viewport } from 'next';
import { Montserrat } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

// Brand typeface, self-hosted by next/font; globals.css reads it through --font-montserrat.
const montserrat = Montserrat({ subsets: ['latin'], variable: '--font-montserrat' });

export const metadata: Metadata = {
  title: 'GANNAR — Apuestas deportivas',
  description: 'Billetera con gestión de riesgo para apuestas deportivas',
};

// Mobile first: device width, and the browser chrome takes the page background.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0f1328',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="es" className={montserrat.variable}>
      {/*
        Browser extensions (ColorZilla, Grammarly, ...) add attributes to <body> before React
        hydrates. suppressHydrationWarning only applies to this element's own attributes, one
        level deep: mismatches inside the app are still reported.
      */}
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
