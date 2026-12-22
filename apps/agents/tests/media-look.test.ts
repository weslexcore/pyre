// How a stored file reaches the model: photos it can take as pixels go as
// themselves, a PDF as its text, and video, HEIC and oversized photos through
// the vision model's description. And what the model is finally handed.

import { describe, expect, it, vi } from 'vitest';
import {
  IMAGE_INLINE_MAX_BYTES,
  lookAt,
  lookModelOutput,
  MEDIA_MAX_BYTES,
  planLook,
} from '../agent/lib/media/look';

const file = (fileName: string, mimeType: string) => ({
  fileName,
  mimeType,
  about: 'the shift note of 2026-12-20: "heater short-cycling"',
});

describe('planLook', () => {
  it('sends a small photo as itself', () => {
    expect(planLook('image/jpeg', 400_000)).toBe('image');
    expect(planLook('IMAGE/PNG; charset=binary', 400_000)).toBe('image');
  });

  it('has the vision model describe what the agent cannot take', () => {
    expect(planLook('image/jpeg', IMAGE_INLINE_MAX_BYTES + 1)).toBe('describe');
    expect(planLook('image/heic', 400_000)).toBe('describe');
    expect(planLook('video/quicktime', 20_000_000)).toBe('describe');
    expect(planLook('video/mp4', 1_000)).toBe('describe');
  });

  it('reads a PDF', () => {
    expect(planLook('application/pdf', 1_000_000)).toBe('pdf');
  });

  it('refuses what it cannot open', () => {
    expect(planLook('application/zip', 1_000)).toBe('unsupported');
    expect(planLook('video/mp4', MEDIA_MAX_BYTES + 1)).toBe('unsupported');
  });
});

describe('lookAt', () => {
  it('hands a photo over as base64 pixels', async () => {
    const describe = vi.fn();
    const look = await lookAt(file('leak.jpg', 'image/jpeg'), new Uint8Array([1, 2, 3]), { describe });
    expect(look).toMatchObject({ seen: 'image', mediaType: 'image/jpeg', file: 'AQID' });
    expect(describe).not.toHaveBeenCalled();
  });

  it('has a video watched, passing the question along', async () => {
    const describe = vi.fn().mockResolvedValue('Water drips from the left tub valve; display reads E3.');
    const look = await lookAt(file('leak.mov', 'video/quicktime'), new Uint8Array(10), {
      describe,
      question: 'what does the display say?',
    });
    expect(describe).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: 'video/quicktime', question: 'what does the display say?' }),
      undefined
    );
    expect(look).toMatchObject({ seen: 'text', text: expect.stringContaining('E3') });
    expect(look.note).toContain('vision model');
  });

  it('says so when the vision model fails, rather than failing the turn', async () => {
    const describe = vi.fn().mockRejectedValue(new Error('gateway down'));
    const look = await lookAt(file('shelf.heic', 'image/heic'), new Uint8Array(10), { describe });
    expect(look).toMatchObject({ seen: 'nothing' });
  });

  it('refuses a file that is not a PDF after all', async () => {
    const look = await lookAt(file('fake.pdf', 'application/pdf'), new TextEncoder().encode('hello'));
    expect(look).toMatchObject({ seen: 'nothing' });
  });

  it('turns away other kinds of file', async () => {
    const look = await lookAt(file('a.zip', 'application/zip'), new Uint8Array(10));
    expect(look).toMatchObject({ seen: 'nothing', note: expect.stringContaining('only photos') });
  });
});

describe('lookModelOutput', () => {
  const base = { mediaId: 'm1', fileName: 'leak.jpg', about: 'a note' };

  it('gives the model the image as a content part, with what it is', () => {
    const out = lookModelOutput({
      ...base,
      look: { seen: 'image', mediaType: 'image/jpeg', note: 'The photo:', file: 'AQID' },
    });
    expect(out.type).toBe('content');
    const parts = (out as { value: { type: string }[] }).value;
    expect(parts[0]).toMatchObject({ type: 'text', text: expect.stringContaining('"fileName":"leak.jpg"') });
    expect(parts[0]).toMatchObject({ text: expect.not.stringContaining('AQID') });
    expect(parts[1]).toEqual({ type: 'file', data: { type: 'data', data: 'AQID' }, mediaType: 'image/jpeg' });
  });

  it('gives a description or a PDF text as text', () => {
    const out = lookModelOutput({ ...base, look: { seen: 'text', note: 'Described:', text: 'A cracked filter.' } });
    expect(out).toEqual({ type: 'text', value: expect.stringContaining('A cracked filter.') });
  });

  it('passes an error through', () => {
    expect(lookModelOutput({ error: 'No such file' })).toEqual({
      type: 'text',
      value: '{"error":"No such file"}',
    });
  });
});
