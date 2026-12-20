// Turn detection from made-up microphone levels: 20 ms frames, quiet at 0.002
// and talking at 0.1 unless a test says otherwise.
import { describe, expect, it } from 'vitest';
import {
  createTurnDetector,
  frameLevel,
  INTERRUPT_DETECTOR,
  type TurnEvent,
} from './turn-detector';

const FRAME_MS = 20;
const QUIET = 0.002;
const TALK = 0.1;

/** Feed `ms` of one level; the events it caused, with when (ms from the start of the feed). */
function feed(
  detector: ReturnType<typeof createTurnDetector>,
  level: number,
  ms: number
): Array<[TurnEvent, number]> {
  const events: Array<[TurnEvent, number]> = [];
  for (let at = FRAME_MS; at <= ms; at += FRAME_MS) {
    const event = detector.push(level, FRAME_MS);
    if (event) events.push([event, at]);
  }
  return events;
}

describe('createTurnDetector', () => {
  it('hears a turn start, and ends it once the person has paused', () => {
    const detector = createTurnDetector();
    expect(feed(detector, QUIET, 1000)).toEqual([]);
    expect(feed(detector, TALK, 1500)).toEqual([['start', 120]]);
    expect(detector.talking).toBe(true);
    expect(feed(detector, QUIET, 2000)).toEqual([['end', 660]]);
    expect(detector.talking).toBe(false);
  });

  it('does not end the turn on the short gaps between words', () => {
    const detector = createTurnDetector();
    feed(detector, QUIET, 500);
    expect(feed(detector, TALK, 600)).toEqual([['start', 120]]);
    expect(feed(detector, QUIET, 600)).toEqual([]);
    expect(feed(detector, TALK, 600)).toEqual([]);
    expect(feed(detector, QUIET, 640)).toEqual([]);
    expect(feed(detector, QUIET, 40)).toEqual([['end', 20]]);
  });

  it('ignores a click too short to be talking', () => {
    const detector = createTurnDetector();
    feed(detector, QUIET, 500);
    expect(feed(detector, TALK, 80)).toEqual([]);
    expect(feed(detector, QUIET, 2000)).toEqual([]);
  });

  it('drops a turn that was barely any sound', () => {
    const detector = createTurnDetector();
    feed(detector, QUIET, 500);
    // Just long enough to start, then nothing.
    expect(feed(detector, TALK, 140)).toEqual([['start', 120]]);
    expect(feed(detector, QUIET, 1000)).toEqual([['cancel', 660]]);
  });

  it('takes speech over a noisy room, and not the room itself', () => {
    const detector = createTurnDetector();
    // A steady hum: once the detector has its measure, it is background.
    feed(detector, 0.03, 60_000);
    detector.reset();
    expect(feed(detector, 0.03, 3000)).toEqual([]);
    expect(feed(detector, 0.2, 1000)).toEqual([['start', 120]]);
    expect(feed(detector, 0.03, 1500)).toEqual([['end', 660]]);
  });

  it('ends a turn that never goes quiet at the limit', () => {
    const detector = createTurnDetector({ maxTurnMs: 5000 });
    feed(detector, QUIET, 500);
    const events = feed(detector, TALK, 6000);
    expect(events[0]).toEqual(['start', 120]);
    expect(events[1]).toEqual(['end', 5000]);
  });

  it('forgets an open turn on reset', () => {
    const detector = createTurnDetector();
    feed(detector, QUIET, 500);
    feed(detector, TALK, 400);
    detector.reset();
    expect(detector.talking).toBe(false);
    expect(feed(detector, QUIET, 2000)).toEqual([]);
  });
});

describe('a pause given its own length', () => {
  const talking = () => {
    const detector = createTurnDetector();
    feed(detector, QUIET, 500);
    feed(detector, TALK, 600);
    return detector;
  };

  it('says how long the turn has been quiet, and whether it is worth sending', () => {
    const detector = createTurnDetector();
    feed(detector, QUIET, 500);
    expect(detector.quietMs).toBe(0);
    expect(detector.worthSending).toBe(false);
    feed(detector, TALK, 600);
    expect(detector.quietMs).toBe(0);
    expect(detector.worthSending).toBe(true);
    feed(detector, QUIET, 300);
    expect(detector.quietMs).toBe(300);
    feed(detector, TALK, 20);
    expect(detector.quietMs).toBe(0);
  });

  it('ends sooner when the words were finished', () => {
    const detector = talking();
    expect(feed(detector, QUIET, 300)).toEqual([]);
    detector.endAfter(450);
    expect(feed(detector, QUIET, 400)).toEqual([['end', 160]]);
  });

  it('ends at once when the pause is already longer than it was given', () => {
    const detector = talking();
    feed(detector, QUIET, 600);
    detector.endAfter(450);
    expect(feed(detector, QUIET, 40)).toEqual([['end', 20]]);
  });

  it('waits longer on words left hanging', () => {
    const detector = talking();
    feed(detector, QUIET, 300);
    detector.endAfter(1400);
    expect(feed(detector, QUIET, 1080)).toEqual([]);
    expect(feed(detector, QUIET, 40)).toEqual([['end', 20]]);
  });

  it('forgets the length when they talk again', () => {
    const detector = talking();
    feed(detector, QUIET, 300);
    detector.endAfter(1400);
    feed(detector, TALK, 200);
    expect(feed(detector, QUIET, 1000)).toEqual([['end', 660]]);
  });

  it('does not carry the length into the next turn', () => {
    const detector = talking();
    feed(detector, QUIET, 300);
    detector.endAfter(1400);
    detector.reset();
    feed(detector, QUIET, 500);
    feed(detector, TALK, 600);
    expect(feed(detector, QUIET, 1000)).toEqual([['end', 660]]);
  });
});

describe('talking over the assistant', () => {
  it('takes a clear voice for an interruption, and not a quieter echo or a cough', () => {
    const detector = createTurnDetector(INTERRUPT_DETECTOR);
    // The assistant's own voice coming back through the microphone, faintly.
    expect(feed(detector, 0.02, 5000)).toEqual([]);
    // A cough: loud, but over at once.
    expect(feed(detector, 0.3, 200)).toEqual([]);
    expect(feed(detector, 0.02, 500)).toEqual([]);
    // Somebody talking.
    expect(feed(detector, 0.3, 1000)).toEqual([['start', 240]]);
  });

  it('hears speech through the dips between syllables', () => {
    const detector = createTurnDetector(INTERRUPT_DETECTOR);
    feed(detector, 0.02, 2000);
    // 120 ms of voice, 80 ms of nearly nothing, over and over.
    const events: TurnEvent[] = [];
    for (let i = 0; i < 6 && events.length === 0; i++) {
      events.push(...feed(detector, 0.3, 120).map(([event]) => event));
      events.push(...feed(detector, 0.01, 80).map(([event]) => event));
    }
    expect(events).toEqual(['start']);
  });

  it('carries on as a turn opened by the interruption, ending on the pause', () => {
    const detector = createTurnDetector();
    feed(detector, QUIET, 500);
    detector.open(300);
    expect(detector.talking).toBe(true);
    expect(feed(detector, TALK, 400)).toEqual([]);
    expect(feed(detector, QUIET, 1000)).toEqual([['end', 660]]);
  });
});

describe('frameLevel', () => {
  it('is the root mean square of the samples', () => {
    expect(frameLevel(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(frameLevel(new Float32Array(8))).toBe(0);
    expect(frameLevel(new Float32Array(0))).toBe(0);
  });
});
