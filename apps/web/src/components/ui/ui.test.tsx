import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Alert, Badge, Button, Card, DataTable, Field, Logo, TableScroll } from './index';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('design tokens', () => {
  const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');

  it.each([
    ['--g-bg', '#0f1328'],
    ['--g-surface', '#1b203c'],
    ['--g-surface-2', '#283152'],
    ['--g-primary', '#0b78d0'],
    ['--g-text', '#e8e5ff'],
    ['--g-text-muted', '#7d7e97'],
    ['--g-text-soft', '#a3a5bd'],
    ['--g-success', '#3bbf57'],
    ['--g-warning', '#ffb300'],
    ['--g-danger', '#e51a2a'],
  ])('defines the brand token %s = %s', (name, value) => {
    expect(css).toMatch(new RegExp(`${name}:\\s*${value}`, 'i'));
  });

  it('uses Montserrat through the next/font variable', () => {
    expect(css).toContain('var(--font-montserrat)');
  });
});

describe('Logo', () => {
  it('renders the white wordmark by default with an accessible name', () => {
    const out = html(<Logo />);
    expect(out).toContain('src="/brand/gannar-wordmark.svg"');
    expect(out).toContain('alt="Gannar"');
  });

  it('renders the compact mark', () => {
    expect(html(<Logo variant="mark" />)).toContain('src="/brand/gannar-mark.svg"');
  });
});

describe('Button', () => {
  it('is a primary, non-submitting button by default', () => {
    const out = html(<Button>Apostar</Button>);
    expect(out).toBe('<button type="button" class="g-btn g-btn--primary">Apostar</button>');
  });

  it('supports the secondary and danger variants and native props', () => {
    expect(html(<Button variant="secondary">x</Button>)).toContain('g-btn--secondary');
    const danger = html(
      <Button variant="danger" type="submit" disabled>
        Borrar
      </Button>,
    );
    expect(danger).toContain('g-btn--danger');
    expect(danger).toContain('type="submit"');
    expect(danger).toContain('disabled=""');
  });
});

describe('Card', () => {
  it('renders a section with an optional heading', () => {
    expect(html(<Card title="Saldo">100</Card>)).toBe(
      '<section class="g-card"><h2 class="g-card__title">Saldo</h2>100</section>',
    );
    expect(html(<Card>sin título</Card>)).toBe('<section class="g-card">sin título</section>');
  });
});

describe('Badge', () => {
  it.each(['neutral', 'success', 'warning', 'danger'] as const)('renders the %s tone', (tone) => {
    expect(html(<Badge tone={tone}>x</Badge>)).toBe(
      `<span class="g-badge g-badge--${tone}">x</span>`,
    );
  });

  it('is neutral by default', () => {
    expect(html(<Badge>PENDING</Badge>)).toContain('g-badge--neutral');
  });
});

describe('Field', () => {
  it('links the label to the input', () => {
    const out = html(<Field id="stake" label="Monto" />);
    expect(out).toContain('<label for="stake"');
    expect(out).toContain('id="stake"');
    expect(out).not.toContain('aria-invalid');
  });

  it('marks the input invalid and describes it with the error', () => {
    const out = html(<Field id="stake" label="Monto" error="Saldo insuficiente" />);
    expect(out).toContain('aria-invalid="true"');
    expect(out).toContain('aria-describedby="stake-error"');
    expect(out).toContain(
      '<p id="stake-error" class="g-field__error" role="alert">Saldo insuficiente</p>',
    );
  });
});

describe('DataTable', () => {
  const columns = [
    { key: 'name', header: 'Jugador' },
    { key: 'level', header: 'Riesgo', render: (r: { level: string }) => <Badge>{r.level}</Badge> },
  ];

  it('renders headers and one row per item, using render when given', () => {
    const out = html(
      <DataTable
        columns={columns}
        rows={[{ id: 'p1', name: 'Ana', level: 'HIGH' }]}
        rowKey={(r) => r.id}
      />,
    );
    expect(out).toContain('<th scope="col">Jugador</th><th scope="col">Riesgo</th>');
    expect(out).toContain(
      '<td>Ana</td><td><span class="g-badge g-badge--neutral">HIGH</span></td>',
    );
  });

  it('shows the empty message when there are no rows', () => {
    const out = html(
      <DataTable columns={columns} rows={[]} rowKey={() => ''} empty="Sin jugadores" />,
    );
    // HTML attribute names are case-insensitive: React writes colSpan.
    expect(out.toLowerCase()).toContain(
      '<td colspan="2" class="g-table__empty">sin jugadores</td>',
    );
  });
});

describe('Alert', () => {
  it.each(['neutral', 'success', 'warning', 'danger'] as const)(
    'renders a %s message block',
    (tone) => {
      expect(html(<Alert tone={tone}>Hola</Alert>)).toBe(
        `<p class="g-alert g-alert--${tone}">Hola</p>`,
      );
    },
  );

  it('adds an accessible close button when it can be dismissed', () => {
    const out = html(
      <Alert tone="danger" onClose={() => undefined}>
        Rechazada
      </Alert>,
    );
    expect(out).toContain('class="g-alert g-alert--danger g-alert--closable"');
    expect(out).toContain('<span>Rechazada</span>');
    expect(out).toContain('type="button"');
    expect(out).toContain('aria-label="Cerrar aviso"');
  });
});

describe('TableScroll', () => {
  it('is a labelled, keyboard-focusable region so a wide table scrolls inside it', () => {
    expect(html(<TableScroll label="Jugadores">x</TableScroll>)).toBe(
      '<div class="g-table-wrap" role="region" aria-label="Jugadores" tabindex="0">x</div>',
    );
  });
});
