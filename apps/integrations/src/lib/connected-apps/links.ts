// Where connected apps live in the dashboard, and links that work outside it.
// Pure and client-bundle-safe.

export const CONNECTED_APPS_HREF = '/admin/ask/apps';

/** The page where the person applies or dismisses one proposed change. */
export const changeHref = (actionId: string): string => `/admin/ask/changes/${actionId}`;

/**
 * A read's answer with its dashboard paths made whole. The reads link as the
 * dashboard does (/admin/…), which means nothing in somebody else's app.
 */
export function withFullLinks<T>(value: T, origin: string): T {
  if (typeof value === 'string') {
    return (/^\/admin(?:[/?#]\S*)?$/.test(value) ? `${origin}${value}` : value) as T;
  }
  if (Array.isArray(value)) return value.map((item) => withFullLinks(item, origin)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, withFullLinks(item, origin)])
    ) as T;
  }
  return value;
}
