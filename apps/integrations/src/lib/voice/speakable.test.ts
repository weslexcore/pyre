import { describe, expect, it } from 'vitest';
import { MAX_SPEECH_TEXT } from './limits';
import { speechPieces, toSpeech } from './speakable';

describe('toSpeech', () => {
  it('says a link by its words and leaves addresses out', () => {
    expect(
      toSpeech('See the [closing checklist](/admin/sops/closing) or https://example.com/x.')
    ).toBe('See the closing checklist or');
  });

  it('takes off emphasis, inline code and headings', () => {
    expect(toSpeech('## Next shift\n\nYou are on **Tuesday** at _4pm_ with `Sam`.')).toBe(
      'Next shift. You are on Tuesday at 4pm with Sam.'
    );
  });

  it('reads a list as sentences', () => {
    expect(toSpeech('Do this:\n\n- Drain the tub\n- [ ] Rinse the filter.\n1. Refill')).toBe(
      'Do this: Drain the tub. Rinse the filter. Refill.'
    );
  });

  it('leaves code blocks and tables on screen', () => {
    const markdown = [
      'Here are the readings.',
      '',
      '| Tub | pH |',
      '| --- | --- |',
      '| Left | 7.4 |',
      '',
      '```sql',
      'select 1;',
      '```',
      'That is all.',
    ].join('\n');
    expect(toSpeech(markdown)).toBe('Here are the readings. That is all.');
  });

  it('keeps a snake_case word whole', () => {
    expect(toSpeech('The free_chlorine_ppm reading is low.')).toBe(
      'The free_chlorine_ppm reading is low.'
    );
  });
});

describe('speechPieces', () => {
  it('has nothing to say for an answer that is only a table', () => {
    expect(speechPieces('| a | b |\n| - | - |')).toEqual([]);
  });

  it('says a short answer in one piece', () => {
    expect(speechPieces('Your next shift is Tuesday at 4pm.')).toEqual([
      'Your next shift is Tuesday at 4pm.',
    ]);
  });

  it('starts with a short piece of whole sentences, then longer ones', () => {
    const sentence = 'The left tub was shocked on Monday morning before opening.';
    const pieces = speechPieces(Array.from({ length: 20 }, () => sentence).join(' '));
    expect(pieces.length).toBeGreaterThan(2);
    expect((pieces[0] as string).length).toBeLessThanOrEqual(220);
    expect((pieces[1] as string).length).toBeGreaterThan(220);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(MAX_SPEECH_TEXT);
      expect(piece.endsWith('.')).toBe(true);
    }
    expect(pieces.join(' ')).toBe(Array.from({ length: 20 }, () => sentence).join(' '));
  });

  it('stops a long answer and says the rest is on screen', () => {
    const sentence = 'The left tub was shocked on Monday morning before opening.';
    const pieces = speechPieces(Array.from({ length: 200 }, () => sentence).join(' '));
    expect(pieces[pieces.length - 1]).toBe('The rest is on screen.');
    expect(pieces.join(' ').length).toBeLessThan(2_600);
  });

  it('cuts a run of words with no full stop to fit', () => {
    const pieces = speechPieces(Array.from({ length: 400 }, () => 'word').join(' '));
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(MAX_SPEECH_TEXT);
  });
});
