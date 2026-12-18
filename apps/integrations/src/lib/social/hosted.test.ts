import { describe, expect, it } from 'vitest';
import { bundleKey, cacheControlFor } from './hosted';

describe('bundleKey', () => {
  it('opens the preview shell at the root', () => {
    expect(bundleKey(undefined)).toBe('preview/index.html');
    expect(bundleKey('')).toBe('preview/index.html');
  });

  it('maps file paths straight through', () => {
    expect(bundleKey('posts/closed-sign/index.html')).toBe('posts/closed-sign/index.html');
    expect(bundleKey('assets/brand-AbC123.css')).toBe('assets/brand-AbC123.css');
    expect(bundleKey('__posts.json')).toBe('__posts.json');
  });

  it('serves a folder path as its index.html', () => {
    expect(bundleKey('preview/')).toBe('preview/index.html');
  });

  it('decodes escaped names', () => {
    expect(bundleKey('assets/hero%20shot.webp')).toBe('assets/hero shot.webp');
  });

  it('refuses dot segments and bad escapes', () => {
    expect(bundleKey('posts/../../secret')).toBeNull();
    expect(bundleKey('posts/%2e%2e/x')).toBeNull();
    expect(bundleKey('./preview/index.html')).toBeNull();
    expect(bundleKey('%E0%A4%A')).toBeNull();
  });
});

describe('cacheControlFor', () => {
  it('keeps hashed assets for good and revalidates the rest, never in shared caches', () => {
    expect(cacheControlFor({ type: 'text/css', base64: '', immutable: true })).toBe(
      'private, max-age=31536000, immutable'
    );
    expect(cacheControlFor({ type: 'text/html', base64: '', immutable: false })).toBe(
      'private, no-cache'
    );
  });
});
