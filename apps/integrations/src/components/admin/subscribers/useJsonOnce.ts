import { useEffect, useState } from 'react';
import { sendJson } from '@/lib/client/api';

/**
 * Reads a URL once and keeps the route's own error message. Not cached: for
 * something too big, or too private, to leave in the browser's storage. Null
 * reads nothing.
 */
export function useJsonOnce<T>(url: string | null): { data: T | null; error: string | null } {
  const [state, setState] = useState<{ data: T | null; error: string | null }>({
    data: null,
    error: null,
  });
  useEffect(() => {
    let gone = false;
    setState({ data: null, error: null });
    if (!url) return;
    sendJson<T>(url, 'GET').then(
      (data) => !gone && setState({ data, error: null }),
      (e) => !gone && setState({ data: null, error: e instanceof Error ? e.message : String(e) })
    );
    return () => {
      gone = true;
    };
  }, [url]);
  return state;
}
