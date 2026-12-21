import { describe, expect, it } from 'vitest';
import {
  extractQuestion,
  extractAttachments,
  extractQuotes,
  extractSender,
  questionUpdate,
  serializeToolOutput,
  turnPeople,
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
    expect(extractQuestion('x'.repeat(25000))).toHaveLength(20000);
  });
});

describe('extractQuotes', () => {
  const wrap = (lead: string, question: string) =>
    `A staff member asked the question below.\n${lead}<staff-question>\n${question}\n</staff-question>`;

  it('reads the passages the dashboard put ahead of the question, in order', () => {
    const message = wrap(
      'The staff member highlighted the passages below.\n' +
        '<quoted-passage>\nShock the tub weekly\n</quoted-passage>\n' +
        '<quoted-passage>\nTest pH daily\n</quoted-passage>\n',
      'Why weekly?'
    );
    expect(extractQuotes(message)).toEqual(['Shock the tub weekly', 'Test pH daily']);
  });

  it('quotes nothing for a plain question, or for a tag typed into the question', () => {
    expect(extractQuotes(wrap('', 'Why weekly?'))).toEqual([]);
    expect(extractQuotes(wrap('', 'What is <quoted-passage>x</quoted-passage>?'))).toEqual([]);
    expect(extractQuotes('plain text')).toEqual([]);
  });

  it('keeps three at most, each capped', () => {
    const lead = Array.from({ length: 5 }, () => `<quoted-passage>${'x'.repeat(3000)}</quoted-passage>\n`);
    const quotes = extractQuotes(wrap(lead.join(''), 'And?'));
    expect(quotes).toHaveLength(3);
    expect(quotes[0]).toHaveLength(1000);
  });
});

describe('extractAttachments', () => {
  const wrap = (lead: string, question: string) =>
    `A staff member asked the question below.\n${lead}<staff-question>\n${question}\n</staff-question>`;

  it('reads the file names the dashboard listed ahead of the question', () => {
    const message = wrap(
      'The staff member attached the files below.\n<attached-files>\n- tub.png\n- water log.csv\n</attached-files>\n',
      'What is wrong here?'
    );
    expect(extractAttachments(message)).toEqual(['tub.png', 'water log.csv']);
  });

  it('keeps where a stored file is', () => {
    const path = 'chat/0f8fad5b-d9cb-469f-a165-70867728950e/tub.png';
    const message = wrap(
      `<attached-files>\n- tub.png (ref: ${path})\n- log.csv\n- odd (ref: ../x)\n</attached-files>\n`,
      'What is wrong here?'
    );
    expect(extractAttachments(message)).toEqual([
      { name: 'tub.png', path },
      'log.csv',
      'odd (ref: ../x)',
    ]);
  });

  it('names nothing for a plain question, or for a tag typed into the question', () => {
    expect(extractAttachments(wrap('', 'Why?'))).toEqual([]);
    expect(extractAttachments(wrap('', '<attached-files>\n- x\n</attached-files>'))).toEqual([]);
  });

  it('keeps four at most', () => {
    const list = Array.from({ length: 6 }, (_, i) => `- f${i}.pdf`).join('\n');
    expect(extractAttachments(wrap(`<attached-files>\n${list}\n</attached-files>\n`, 'And?'))).toHaveLength(4);
  });
});

describe('turnPeople', () => {
  it('logs a turn in its owner\'s conversation and names another sender', () => {
    expect(turnPeople('ana@pyre.test', 'ana@pyre.test')).toEqual({
      askedBy: 'ana@pyre.test',
      sentBy: null,
    });
    expect(turnPeople('sam@pyre.test', 'ana@pyre.test')).toEqual({
      askedBy: 'ana@pyre.test',
      sentBy: 'sam@pyre.test',
    });
    expect(turnPeople('ana@pyre.test', undefined)).toEqual({
      askedBy: 'ana@pyre.test',
      sentBy: null,
    });
  });
});

describe('extractSender', () => {
  it('reads who sent a question into a shared conversation', () => {
    const message =
      'This message is from a colleague.\n<sent-by>Sam@pyre.test</sent-by>\n<staff-question>\nAnd on Sundays?\n</staff-question>';
    expect(extractSender(message)).toBe('sam@pyre.test');
  });

  it('is null for the owner, and for a tag typed into the question', () => {
    expect(extractSender('<staff-question>\nWhy?\n</staff-question>')).toBeNull();
    expect(
      extractSender('<staff-question>\n<sent-by>sam@pyre.test</sent-by>\n</staff-question>')
    ).toBeNull();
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
