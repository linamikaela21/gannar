import { describe, expect, it } from 'vitest';
import { cursorView, popCursor, pushCursor, type CursorState } from './cursor-pages';

const A = '/api/admin/decisions?limit=10&playerId=a';
const B = '/api/admin/decisions?limit=10&playerId=b';

describe('cursor pages', () => {
  it('starts on page 1 with the base url', () => {
    expect(cursorView({ base: A, stack: [] }, A)).toEqual({ url: A, page: 1 });
  });

  it('appends the cursor to the url as the operator moves forward and back', () => {
    let s: CursorState = { base: A, stack: [] };
    s = pushCursor(s, A, 'c1');
    s = pushCursor(s, A, 'c 2');
    expect(cursorView(s, A)).toEqual({ url: `${A}&cursor=c%202`, page: 3 });
    s = popCursor(s, A);
    expect(cursorView(s, A)).toEqual({ url: `${A}&cursor=c1`, page: 2 });
  });

  it('uses ? when the base has no query string', () => {
    const s = pushCursor({ base: '/x', stack: [] }, '/x', 'c1');
    expect(cursorView(s, '/x').url).toBe('/x?cursor=c1');
  });

  it("drops the previous base's cursors when the base changes (other player)", () => {
    const s = pushCursor({ base: A, stack: [] }, A, 'cursor-of-a');
    expect(cursorView(s, B)).toEqual({ url: B, page: 1 });
    expect(cursorView(pushCursor(s, B, 'b1'), B)).toEqual({ url: `${B}&cursor=b1`, page: 2 });
    expect(cursorView(popCursor(s, B), B)).toEqual({ url: B, page: 1 });
  });
});
