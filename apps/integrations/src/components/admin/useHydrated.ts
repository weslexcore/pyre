// Whether React has taken over the server-drawn page yet. A button pressed
// before then does nothing, which on a slow phone looks like a broken page:
// one that a page is all about stays disabled until it works.

import { useEffect, useState } from 'react';

export function useHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}
