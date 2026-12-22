import { describe, expect, it } from 'vitest';
import { downsample, encodeWav, joinFrames, looksLikeWav, toBase64 } from './wav';

describe('joinFrames', () => {
  it('puts the frames end to end', () => {
    const joined = joinFrames([new Float32Array([1, 2]), new Float32Array([3])]);
    expect(Array.from(joined)).toEqual([1, 2, 3]);
  });
});

describe('downsample', () => {
  it('averages each run of input into one output sample', () => {
    const out = downsample(new Float32Array([0, 1, 0, 1, 1, 1]), 48_000, 16_000);
    expect(out).toHaveLength(2);
    expect(out[0]).toBeCloseTo(1 / 3);
    expect(out[1]).toBeCloseTo(1);
  });

  it('handles a rate that is not a whole multiple', () => {
    const out = downsample(new Float32Array(44_100).fill(0.25), 44_100, 16_000);
    expect(out).toHaveLength(16_000);
    expect(out[15_999]).toBeCloseTo(0.25);
  });

  it('leaves audio already at or below the target rate', () => {
    const samples = new Float32Array([0.1, 0.2]);
    expect(downsample(samples, 16_000, 16_000)).toBe(samples);
    expect(downsample(samples, 8_000, 16_000)).toBe(samples);
  });
});

describe('encodeWav', () => {
  it('writes a 16-bit mono PCM file', () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 2]), 16_000);
    const view = new DataView(wav.buffer);
    expect(wav).toHaveLength(44 + 8);
    expect(looksLikeWav(wav)).toBe(true);
    expect(view.getUint32(4, true)).toBe(36 + 8);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint32(40, true)).toBe(8);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(32_767);
    expect(view.getInt16(48, true)).toBe(-32_767);
    // Out of range is clipped, not wrapped.
    expect(view.getInt16(50, true)).toBe(32_767);
  });
});

describe('toBase64', () => {
  it('round-trips more bytes than one call can spread', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 251);
    const back = Uint8Array.from(atob(toBase64(bytes)), (c) => c.charCodeAt(0));
    expect(back).toEqual(bytes);
  });
});

describe('looksLikeWav', () => {
  it('turns away anything else', () => {
    expect(looksLikeWav(new Uint8Array(100))).toBe(false);
    expect(looksLikeWav(new Uint8Array(10))).toBe(false);
  });
});
