import type { Metadata, Viewport } from 'next';
import { Montserrat } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';
import { siteUrl } from './site';

// Brand typeface, self-hosted by next/font; globals.css reads it through --font-montserrat.
const montserrat = Montserrat({ subsets: ['latin'], variable: '--font-montserrat' });

const SITE = siteUrl(process.env);
const TITLE = 'GANNAR — Apuestas deportivas';
const DESCRIPTION =
  'Apuestas deportivas en vivo y antes del partido, con una billetera que decide en tiempo real: saldo, límites y riesgo en cada apuesta.';

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    locale: 'es_AR',
    siteName: 'GANNAR',
    url: '/',
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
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
