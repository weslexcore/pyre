// What /api/admin/web-image will fetch: only addresses the agent's tools
// signed, and only public ones. The signature here must match the one
// apps/agents makes (its tests/web-image.test.ts pins the same value).

import { describe, expect, it } from 'vitest';
import { fetchWebImage, isPublicAddress, publicHttpsUrl, signedWebImageUrl } from './web-image';

const SECRET = 'test-secret';
const URL_ = 'https://harvia.com/photos/cilindro.jpg?w=800&h=600';
const SIGNED = '5ddsfSQUfgDiRwQT3GpUk3';

const params = (u: string, s: string) => new URLSearchParams({ u, s });

describe('signedWebImageUrl', () => {
  it('takes an address the agent signed', () => {
    expect(signedWebImageUrl(params(URL_, SIGNED), SECRET)).toBe(URL_);
  });

  it('refuses any other address, signature or secret', () => {
    expect(signedWebImageUrl(params(`${URL_}&d=sam`, SIGNED), SECRET)).toBeNull();
    expect(signedWebImageUrl(params(URL_, 'x'.repeat(22)), SECRET)).toBeNull();
    expect(signedWebImageUrl(params(URL_, ''), SECRET)).toBeNull();
    expect(signedWebImageUrl(params(URL_, SIGNED), 'another')).toBeNull();
    expect(signedWebImageUrl(params(URL_, SIGNED), '')).toBeNull();
  });
});

describe('where it will go', () => {
  it('only public https addresses', () => {
    expect(publicHttpsUrl(URL_)?.hostname).toBe('harvia.com');
    expect(publicHttpsUrl('/b.png', 'https://a.co/x')?.toString()).toBe('https://a.co/b.png');
    for (const bad of [
      'http://harvia.com/a.jpg',
      'https://user:pw@harvia.com/a.jpg',
      'https://localhost/a.jpg',
      'https://127.0.0.1/a.jpg',
      'https://2130706433/a.jpg',
      'https://[::1]/a.jpg',
      'https://169.254.169.254/latest',
      'file:///etc/passwd',
    ]) {
      expect(publicHttpsUrl(bad), bad).toBeNull();
    }
  });

  it('knows private addresses in either family', () => {
    for (const good of ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']) {
      expect(isPublicAddress(good), good).toBe(true);
    }
    for (const bad of [
      '10.1.2.3',
      '192.168.1.1',
      '100.64.0.1',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
      '64:ff9b::a00:1',
      '2002:a00:1::',
      'nope',
    ]) {
      expect(isPublicAddress(bad), bad).toBe(false);
    }
  });

  it('refuses a name that resolves inward, at the connection', async () => {
    // localhost.localdomain and friends vary by machine; a literal never leaves it.
    await expect(fetchWebImage('https://127.0.0.1/a.jpg')).rejects.toThrow('Not a public');
  });
});
