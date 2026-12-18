import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'GANNAR — Apuestas deportivas',
  description: 'Billetera con gestión de riesgo para apuestas deportivas',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="es">
      {/*
        Browser extensions (ColorZilla, Grammarly, ...) add attributes to <body> before React
        hydrates. suppressHydrationWarning only applies to this element's own attributes, one
        level deep: mismatches inside the app are still reported.
      */}
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
