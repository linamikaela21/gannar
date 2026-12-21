'use client';

import { useState, type ReactNode } from 'react';

/**
 * Back office links. Phones fold them behind a "Menú" button so the bar never overflows;
 * from 52rem they are always shown inline and the button is hidden (globals.css).
 */
export function NavMenu({ children }: Readonly<{ children: ReactNode }>) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        className="g-btn g-btn--secondary g-bonav__toggle"
        aria-expanded={open}
        aria-controls="backoffice-menu"
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        Menú
      </button>
      {/* Following a link closes the menu (client navigation keeps this component mounted). */}
      <div
        id="backoffice-menu"
        className={`g-bonav__items${open ? ' g-bonav__items--open' : ''}`}
        onClick={(e) => {
          if (e.target instanceof Element && e.target.closest('a')) setOpen(false);
        }}
      >
        {children}
      </div>
    </>
  );
}
