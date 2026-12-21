import { ImageResponse } from 'next/og';

export const alt = 'GANNAR — Apuestas deportivas con gestión de riesgo en tiempo real';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/** Link preview (WhatsApp, Slack, X…): brand colors and the one-line pitch. */
export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: 80,
        background: '#0f1328',
        color: '#e8e5ff',
      }}
    >
      <div style={{ fontSize: 96, fontWeight: 700, fontStyle: 'italic', color: '#ffffff' }}>
        Gannar
      </div>
      <div style={{ marginTop: 24, fontSize: 44, color: '#51afff' }}>
        Apuestas deportivas con gestión de riesgo en tiempo real
      </div>
    </div>,
    size,
  );
}
