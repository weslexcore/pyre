import type { Resend } from 'resend';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_FILE_BYTES_TOTAL } from '@/lib/knowledge/files';
import { attachmentType, type EmailAttachment, emailFiles } from './email-files';

const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#a33' } });

const attachment = (
  id: string,
  filename: string,
  content_type: string,
  more: Partial<EmailAttachment> = {}
): EmailAttachment => ({
  id,
  filename,
  size: 100,
  content_type,
  content_id: null,
  content_disposition: 'attachment',
  ...more,
});

let stored: Record<string, Buffer>;
let listing: () => Promise<unknown>;
const resend = {
  emails: { receiving: { attachments: { list: () => listing() } } },
} as unknown as Resend;
const open = (attachments: EmailAttachment[], html: string | null = null) =>
  emailFiles(resend, 'rcv-1', { attachments, html, text: 'Hi', subject: 'Towels' });

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  stored = {};
  listing = async () => ({
    data: { data: Object.keys(stored).map((id) => ({ id, download_url: `https://f.test/${id}` })) },
    error: null,
  });
  vi.stubGlobal('fetch', async (url: string) => {
    const bytes = stored[url.split('/').pop() ?? ''];
    return new Response(new Uint8Array(bytes));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('attachmentType', () => {
  it('goes by the name when the mail client gave no useful type', () => {
    expect(attachmentType('a.PDF', 'application/octet-stream')).toBe('application/pdf');
    expect(attachmentType('a.csv', 'application/vnd.ms-excel')).toBe('text/csv');
    expect(attachmentType('a.txt', 'text/plain; charset=utf-8')).toBe('text/plain');
    expect(attachmentType('a.xlsx', 'application/vnd.ms-excel')).toBe('application/vnd.ms-excel');
  });
});

describe('emailFiles', () => {
  it('shrinks a photo, turned the right way up', async () => {
    stored.a = await image(4000, 3000).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const { files, unopened } = await open([attachment('a', 'IMG_1.JPG', 'image/jpeg')]);
    expect(unopened).toEqual([]);
    expect(files).toMatchObject([{ name: 'IMG_1.jpg', mediaType: 'image/jpeg' }]);
    const data = (files[0] as { data: string }).data.split(',')[1];
    expect(await sharp(Buffer.from(data, 'base64')).metadata()).toMatchObject({
      width: 1200,
      height: 1600,
    });
  });

  it('sends an image as the type it is, not the one it claims', async () => {
    stored.a = await image(300, 300).png().toBuffer();
    const { files } = await open([attachment('a', 'a.jpg', 'image/jpeg')]);
    expect(files).toMatchObject([
      { mediaType: 'image/png', data: expect.stringMatching(/^data:image\/png;/) },
    ]);
  });

  it('takes images pasted in the body, but not logos or quoted ones', async () => {
    stored.photo = await image(600, 400).png().toBuffer();
    stored.logo = await image(120, 60).png().toBuffer();
    stored.old = stored.photo;
    const inline = (id: string) =>
      attachment(id, `${id}.png`, 'image/png', {
        content_id: `<${id}@x>`,
        content_disposition: 'inline',
      });
    const { files, unopened } = await open(
      [inline('logo'), inline('old'), inline('photo')],
      '<img src="cid:photo@x"><img src="cid:logo@x"><blockquote><img src="cid:old@x"></blockquote>'
    );
    expect(files.map((f) => f.name)).toEqual(['photo.png']);
    expect(unopened).toEqual([]);
  });

  it('names what it cannot open, with the reason', async () => {
    stored.locked = Buffer.from('%PDF-1.7 trailer << /Encrypt 5 0 R >>');
    stored.fake = Buffer.from('<html>');
    stored.broken = Buffer.from('not an image');
    const { files, unopened } = await open([
      attachment('x', 'stock.xlsx', 'application/vnd.ms-excel'),
      attachment('h', 'IMG_2.HEIC', 'image/heic'),
      attachment('big', 'big.pdf', 'application/pdf', { size: MAX_FILE_BYTES_TOTAL + 1 }),
      attachment('locked', 'locked.pdf', 'application/pdf'),
      attachment('fake', 'fake.pdf', 'application/pdf'),
      attachment('broken', 'broken.png', 'image/png'),
      attachment('gone', 'gone.txt', 'text/plain'),
    ]);
    expect(files).toEqual([]);
    expect(unopened.map((f) => [f.name, f.why])).toEqual([
      ['stock.xlsx', expect.stringContaining('only JPEG')],
      ['IMG_2.HEIC', expect.stringContaining('only JPEG')],
      ['big.pdf', expect.stringContaining('too large')],
      ['locked.pdf', expect.stringContaining('password')],
      ['fake.pdf', expect.stringContaining('not a readable PDF')],
      ['broken.png', expect.stringContaining('could not be read')],
      ['gone.txt', expect.stringContaining('could not be downloaded')],
    ]);
  });

  it('keeps to the limits on count and total size', async () => {
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7 '), Buffer.alloc(2_000_000)]);
    Object.assign(stored, { p1: pdf, p2: pdf });
    const texts = ['t1', 't2', 't3', 't4'];
    for (const id of texts) stored[id] = Buffer.from(id);
    const { files, unopened } = await open([
      attachment('p1', 'p1.pdf', 'application/pdf'),
      attachment('p2', 'p2.pdf', 'application/pdf'),
      ...texts.map((id) => attachment(id, `${id}.txt`, 'text/plain')),
    ]);
    expect(files.map((f) => f.name)).toEqual(['p1.pdf', 't1.txt', 't2.txt', 't3.txt']);
    expect(unopened).toEqual([
      { name: 'p2.pdf', why: expect.stringContaining('together') },
      { name: 't4.txt', why: expect.stringContaining('only 4') },
    ]);
  });

  it('still answers when Resend will not list the files', async () => {
    listing = async () => {
      throw new Error('timeout');
    };
    expect(await open([attachment('a', 'a.txt', 'text/plain')])).toEqual({
      files: [],
      unopened: [{ name: 'a.txt', why: 'it could not be downloaded' }],
    });
  });
});
