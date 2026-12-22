import { describe, expect, it } from 'vitest';
import { MAX_SPEECH_TEXT } from './limits';
import { speechFeed, speechGroup, speechPieces, toSpeech } from './speakable';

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

  it('keeps a sentence with a decimal in it whole', () => {
    expect(speechPieces('The pH is 7.4 now. That is fine.')).toEqual([
      'The pH is 7.4 now. That is fine.',
    ]);
  });

  it('cuts a run of words with no full stop to fit', () => {
    const pieces = speechPieces(Array.from({ length: 400 }, () => 'word').join(' '));
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(MAX_SPEECH_TEXT);
  });
});

describe('speechFeed', () => {
  it('gives each sentence once it is whole, and the last when the block is finished', () => {
    const feed = speechFeed();
    expect(feed.take('It was', false)).toEqual([]);
    expect(feed.take('It was **shocked on Monday**.', false)).toEqual([]);
    expect(feed.take('It was **shocked on Monday**. The pH', false)).toEqual([
      'It was shocked on Monday.',
    ]);
    expect(feed.take('It was **shocked on Monday**. The pH is 7.', false)).toEqual([]);
    expect(feed.take('It was **shocked on Monday**. The pH is 7.4 now. See', false)).toEqual([
      'The pH is 7.4 now.',
    ]);
    expect(
      feed.take(
        'It was **shocked on Monday**. The pH is 7.4 now. See [the log](/admin/water).',
        true
      )
    ).toEqual(['See the log.']);
  });

  it('says a block that arrives whole in one go', () => {
    expect(speechFeed().take('Sam opens. Alex closes.', true)).toEqual([
      'Sam opens.',
      'Alex closes.',
    ]);
  });

  it('starts again with the next block', () => {
    const feed = speechFeed();
    expect(feed.take('Let me check the schedule.', true)).toEqual(['Let me check the schedule.']);
    expect(feed.take('Sam opens tomorrow. Alex', false)).toEqual(['Sam opens tomorrow.']);
    expect(feed.take('Sam opens tomorrow. Alex closes.', true)).toEqual(['Alex closes.']);
  });

  it('leaves out markup that has not been closed yet, and what cannot be said', () => {
    const feed = speechFeed();
    expect(feed.take('It was **shocked. And then **rinsed', false)).toEqual(['It was shocked.']);
    expect(speechFeed().take('| a | b |\n| - | - |', true)).toEqual([]);
  });

  it('stops a long answer and says the rest is on screen, once', () => {
    const feed = speechFeed();
    const sentence = 'The left tub was shocked on Monday morning before opening.';
    const long = Array.from({ length: 200 }, () => sentence).join(' ');
    const said = feed.take(long, true);
    expect(said[said.length - 1]).toBe('The rest is on screen.');
    expect(said.join(' ').length).toBeLessThan(2_600);
    expect(feed.take('And another thing.', true)).toEqual([]);
  });
});

describe('speechGroup', () => {
  it('takes what fits one request from the front, a smaller one first', () => {
    const sentence = 'The left tub was shocked on Monday morning before opening.';
    const waiting = Array.from({ length: 20 }, () => sentence);
    const first = speechGroup(waiting, true);
    expect(first.length).toBeLessThanOrEqual(220);
    expect(first.split(sentence).length - 1).toBe(3);
    const second = speechGroup(waiting, false);
    expect(second.length).toBeGreaterThan(220);
    expect(second.length).toBeLessThanOrEqual(600);
    expect(waiting.length).toBe(20 - 3 - (second.split(sentence).length - 1));
  });

  it('takes one however long, and leaves the pieces of a whole answer as they were', () => {
    expect(speechGroup(['x'.repeat(400)], true)).toHaveLength(400);
    const sentence = 'The left tub was shocked on Monday morning before opening.';
    const pieces = speechPieces(Array.from({ length: 20 }, () => sentence).join(' '));
    const waiting = [...pieces];
    const grouped: string[] = [];
    while (waiting.length > 0) grouped.push(speechGroup(waiting, grouped.length === 0));
    expect(grouped).toEqual(pieces);
  });
});
