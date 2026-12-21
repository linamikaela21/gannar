import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

/** Brand logo, served from /public/brand (white artwork for dark backgrounds). */
export function Logo({
  variant = 'wordmark',
  height = 32,
}: Readonly<{ variant?: 'wordmark' | 'mark'; height?: number }>) {
  const ratio = variant === 'wordmark' ? 470 / 151 : 35 / 32;
  return (
    // Static SVG: next/image adds nothing here and complicates render tests.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`/brand/gannar-${variant}.svg`}
      alt="Gannar"
      height={height}
      width={Math.round(height * ratio)}
    />
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger';
};

export function Button({ variant = 'primary', type = 'button', className, ...rest }: ButtonProps) {
  return <button type={type} className={cx('g-btn', `g-btn--${variant}`, className)} {...rest} />;
}

export function Card({ title, children }: Readonly<{ title?: ReactNode; children?: ReactNode }>) {
  return (
    <section className="g-card">
      {title !== undefined && <h2 className="g-card__title">{title}</h2>}
      {children}
    </section>
  );
}

export type Tone = 'neutral' | 'success' | 'warning' | 'danger';

export function Badge({
  tone = 'neutral',
  children,
}: Readonly<{ tone?: Tone; children?: ReactNode }>) {
  return <span className={`g-badge g-badge--${tone}`}>{children}</span>;
}

/** Message block (rounded rectangle, centered, wraps long text); `onClose` adds a ✕ button. */
export function Alert({
  tone = 'neutral',
  onClose,
  children,
}: Readonly<{ tone?: Tone; onClose?: () => void; children?: ReactNode }>) {
  if (!onClose) return <p className={`g-alert g-alert--${tone}`}>{children}</p>;
  return (
    <p className={`g-alert g-alert--${tone} g-alert--closable`}>
      <span>{children}</span>
      <button type="button" className="g-alert__close" aria-label="Cerrar aviso" onClick={onClose}>
        ✕
      </button>
    </p>
  );
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: ReactNode;
  error?: string;
};

/** Labelled input; an error marks it invalid and is announced to screen readers. */
export function Field({ id, label, error, className, ...input }: FieldProps) {
  const errorId = `${id}-error`;
  return (
    <div className="g-field">
      <label htmlFor={id} className="g-field__label">
        {label}
      </label>
      <input
        id={id}
        className={cx('g-field__input', className)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        {...input}
      />
      {error && (
        <p id={errorId} className="g-field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Wraps a wide table: on a phone it scrolls sideways inside the card instead of pushing the page.
 * Focusable and labelled, so keyboard users can scroll it too (WCAG 2.1.1).
 */
export function TableScroll({
  label,
  children,
}: Readonly<{ label: string; children?: ReactNode }>) {
  return (
    <div className="g-table-wrap" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}

export interface Column<T> {
  key: string;
  header: ReactNode;
  /** Defaults to the row's value at `key`. */
  render?: (row: T) => ReactNode;
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty = 'Sin datos',
}: Readonly<{ columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; empty?: ReactNode }>) {
  return (
    <table className="g-table">
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.key} scope="col">
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={columns.length} className="g-table__empty">
              {empty}
            </td>
          </tr>
        ) : (
          rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((c) => (
                <td key={c.key}>
                  {c.render ? c.render(row) : cellText((row as Record<string, unknown>)[c.key])}
                </td>
              ))}
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}

/** Plain values only: objects need an explicit `render`. */
function cellText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint'
    ? String(value)
    : '';
}

function cx(...names: (string | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}
