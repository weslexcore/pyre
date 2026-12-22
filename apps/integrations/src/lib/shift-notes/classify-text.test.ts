import { MAX_CLASSIFY_TEXT } from '@pyre/signals-core';
import { describe, expect, it } from 'vitest';
import { noteClassifyText } from './classify-text';

describe('noteClassifyText', () => {
  it('reads a note nobody replied to as its body alone', () => {
    expect(noteClassifyText('Out of towels', [])).toBe('Out of towels');
    expect(noteClassifyText('Out of towels', ['  '])).toBe('Out of towels');
  });

  it('puts the replies under the note, oldest first', () => {
    const text = noteClassifyText('Out of towels', ['Ordered a case', 'Arrived today']);
    expect(text.startsWith('Out of towels\n\n')).toBe(true);
    expect(text.indexOf('Reply: Ordered a case')).toBeLessThan(
      text.indexOf('Reply: Arrived today')
    );
  });

  it('drops the oldest replies first when the thread is too long', () => {
    const half = Math.ceil(MAX_CLASSIFY_TEXT * 0.6);
    const text = noteClassifyText('Out of towels', ['a'.repeat(half), 'b'.repeat(half), 'latest']);
    expect(text.length).toBeLessThanOrEqual(MAX_CLASSIFY_TEXT);
    expect(text).not.toContain('aaaa');
    expect(text).toContain('bbbb');
    expect(text).toContain('Reply: latest');
  });
});
