import { describe, expect, it } from 'vitest';
import { FINISHED_PAUSE_MS, pauseFor, UNFINISHED_PAUSE_MS } from './turn-end';

describe('pauseFor', () => {
  it('ends sooner on words that read as finished', () => {
    expect(pauseFor('When was the left tub last shocked?')).toBe(FINISHED_PAUSE_MS);
    expect(pauseFor('Add towels to the order.')).toBe(FINISHED_PAUSE_MS);
    expect(pauseFor('She said "not today."')).toBe(FINISHED_PAUSE_MS);
  });

  it('waits on words left hanging, full stop or not', () => {
    expect(pauseFor('So the left tub and')).toBe(UNFINISHED_PAUSE_MS);
    expect(pauseFor('When was the.')).toBe(UNFINISHED_PAUSE_MS);
    expect(pauseFor('I was thinking, um...')).toBe(UNFINISHED_PAUSE_MS);
    expect(pauseFor('Put it on the list,')).toBe(UNFINISHED_PAUSE_MS);
    expect(pauseFor('Can you send it to.')).toBe(UNFINISHED_PAUSE_MS);
  });

  it('takes a question that ends on a small word as finished', () => {
    expect(pauseFor('Who am I on with?')).toBe(FINISHED_PAUSE_MS);
    expect(pauseFor('What is that for?')).toBe(FINISHED_PAUSE_MS);
    // But not one that ends on a word nothing ends on.
    expect(pauseFor('Is it the?')).toBe(UNFINISHED_PAUSE_MS);
  });

  it('has nothing to say about words with no ending, or none at all', () => {
    expect(pauseFor('Who is on tomorrow')).toBeNull();
    expect(pauseFor('')).toBeNull();
    expect(pauseFor('   ')).toBeNull();
  });
});
