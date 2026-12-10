import { describe, expect, it } from 'vitest';
import {
  extractQuestion,
  questionUpdate,
  serializeToolOutput,
  TRAIL_OUTPUT_MAX_LENGTH,
} from '../agent/lib/knowledge/audit';

describe('extractQuestion', () => {
  it('pulls the question out of the dashboard wrapper', () => {
    const message =
      'A staff member asked the question below. Answer it from the knowledge base.\n' +
      '<staff-question>\nWhat are the benefits of cold plunging?\n</staff-question>';
    expect(extractQuestion(message)).toBe('What are the benefits of cold plunging?');
  });

  it('falls back to the whole message, trimmed and capped', () => {
    expect(extractQuestion('  plain text  ')).toBe('plain text');
    expect(extractQuestion('x'.repeat(5000))).toHaveLength(2000);
  });
});

describe('serializeToolOutput', () => {
  it('keeps strings, pretty-prints objects, and caps long output', () => {
    expect(serializeToolOutput('plain')).toBe('plain');
    expect(serializeToolOutput({ count: 1 })).toBe('{\n  "count": 1\n}');
    expect(serializeToolOutput(undefined)).toBe('');
    const long = serializeToolOutput('x'.repeat(TRAIL_OUTPUT_MAX_LENGTH + 5));
    expect(long.startsWith('x'.repeat(TRAIL_OUTPUT_MAX_LENGTH))).toBe(true);
    expect(long).toContain('5 more characters');
  });
});

describe('questionUpdate', () => {
  const at = '2026-12-09T12:00:00.000Z';

  it('records the first message of a turn as its question', () => {
    expect(questionUpdate({ question: '', steers: [] }, 'Where is the mop?', at)).toEqual({
      question: 'Where is the mop?',
    });
  });

  it('keeps the original question and adds a steer for a later message in the same turn', () => {
    expect(
      questionUpdate({ question: 'Where is the mop?', steers: [] }, 'Only the upstairs one', at)
    ).toEqual({ steers: [{ text: 'Only the upstairs one', at }] });
    const earlier = [{ text: 'Only the upstairs one', at }];
    expect(
      questionUpdate({ question: 'Where is the mop?', steers: earlier }, 'And the bucket', at)
    ).toEqual({ steers: [...earlier, { text: 'And the bucket', at }] });
  });

  it('changes nothing when a replayed hook brings a message already recorded', () => {
    const row = { question: 'Where is the mop?', steers: [{ text: 'Only upstairs', at }] };
    expect(questionUpdate(row, 'Where is the mop?', at)).toBeNull();
    expect(questionUpdate(row, 'Only upstairs', at)).toBeNull();
    expect(questionUpdate({ question: '', steers: [] }, '', at)).toBeNull();
  });
});
