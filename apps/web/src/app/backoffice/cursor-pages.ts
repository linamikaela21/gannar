/**
 * Cursor pagination state: a stack of cursors so "Anterior" goes back without offsets.
 * The stack belongs to the `base` URL it was built for; a different base (e.g. another
 * player's decisions while the component stays mounted) starts again from page 1.
 */
export interface CursorState {
  base: string;
  stack: string[];
}

function stackFor(s: CursorState, base: string): string[] {
  return s.base === base ? s.stack : [];
}

export function cursorView(s: CursorState, base: string): { url: string; page: number } {
  const stack = stackFor(s, base);
  const cursor = stack.at(-1);
  const sep = base.includes('?') ? '&' : '?';
  return {
    url: cursor ? `${base}${sep}cursor=${encodeURIComponent(cursor)}` : base,
    page: stack.length + 1,
  };
}

export function pushCursor(s: CursorState, base: string, cursor: string): CursorState {
  return { base, stack: [...stackFor(s, base), cursor] };
}

export function popCursor(s: CursorState, base: string): CursorState {
  return { base, stack: stackFor(s, base).slice(0, -1) };
}
