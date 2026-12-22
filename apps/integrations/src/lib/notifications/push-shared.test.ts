import { describe, expect, it } from 'vitest';
import {
  applicationServerKey,
  deviceLabel,
  parsePushDevice,
  payloadFor,
  pushUrl,
} from './push-shared';

describe('parsePushDevice', () => {
  const good = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    keys: {
      p256dh:
        'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
      auth: 'tBHItJI5svbpez7KI4CCXg',
    },
  };

  it('accepts what a browser gives', () => {
    expect(parsePushDevice(good)).toEqual({
      endpoint: good.endpoint,
      p256dh: good.keys.p256dh,
      auth: good.keys.auth,
    });
  });

  it('refuses anything else', () => {
    expect(parsePushDevice(null)).toBeNull();
    expect(parsePushDevice({ ...good, endpoint: 'http://example.com/x' })).toBeNull();
    expect(parsePushDevice({ ...good, endpoint: 'https://a b' })).toBeNull();
    expect(parsePushDevice({ ...good, keys: { ...good.keys, auth: 'not base64!' } })).toBeNull();
    expect(parsePushDevice({ endpoint: good.endpoint })).toBeNull();
    expect(parsePushDevice({ ...good, endpoint: `https://${'x'.repeat(1000)}` })).toBeNull();
  });
});

describe('deviceLabel', () => {
  it('names common devices', () => {
    expect(
      deviceLabel(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
      )
    ).toBe('iPhone');
    expect(
      deviceLabel(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      )
    ).toBe('Chrome on Mac');
    expect(
      deviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'
      )
    ).toBe('Firefox on Windows');
    expect(deviceLabel('')).toBe('A browser');
  });
});

describe('payloadFor', () => {
  it('keeps the payload short, linked and tagged by what it is about', () => {
    const p = payloadFor({
      kind: 'schedule_change',
      title: 'Your shift moved',
      body: `${'word '.repeat(200)}`,
      href: '/admin/schedule?view=week',
      source_type: 'shift',
      source_id: 's1',
    });
    expect(p.title).toBe('Your shift moved');
    expect(p.body.length).toBeLessThanOrEqual(300);
    expect(p.url).toBe('/admin/schedule?view=week');
    expect(p.tag).toBe('schedule_change:shift:s1');
  });

  it('opens the inbox when there is no dashboard link', () => {
    expect(pushUrl(null)).toBe('/admin/notifications');
    expect(pushUrl('https://evil.example/admin')).toBe('/admin/notifications');
    expect(pushUrl('//evil.example')).toBe('/admin/notifications');
  });
});

describe('applicationServerKey', () => {
  it('decodes base64url to bytes', () => {
    expect([...applicationServerKey('AQID_-8')]).toEqual([1, 2, 3, 255, 239]);
  });
});
