// Turn detection for voice chat: told how loud each short frame of the
// microphone was, it says when somebody started talking and when they have
// finished, so nobody has to press a button to hand over. Pure (no audio
// APIs), so it is tested with made-up levels; useVoiceChat feeds it.
//
// "Loud" is relative to the room. The detector keeps an estimate of the
// background level, falling to a quieter frame quickly and rising slowly, and
// speech is whatever stands well clear of it. Rising slowly, even while
// somebody talks, is what lets a noise that starts and never stops (a fan, a
// pump) become background instead of a turn that never ends.

export interface TurnDetectorOptions {
  /**
   * This much time above the threshold before it counts as talking: a click
   * or a cough is not a turn. It need not be unbroken; a gap takes away half
   * its own length.
   */
  startMs: number;
  /**
   * This long quiet after talking ends the turn, unless the pause was given
   * its own length (endAfter).
   */
  endSilenceMs: number;
  /** A turn with less talking in it than this is dropped. */
  minSpeechMs: number;
  /** A turn is ended here whether or not the room went quiet. */
  maxTurnMs: number;
  /** Speech is at least this many times the background level. */
  ratio: number;
  /** And never quieter than this, however silent the room (RMS of samples in -1..1). */
  minLevel: number;
  /** How slowly the background estimate rises, as a time constant. */
  floorRiseMs: number;
}

/**
 * Talking over the assistant: what it takes to count as an interruption while
 * the assistant's own voice is in the room. Louder and longer than a turn's
 * start, so the echo of its voice, or a cough, does not cut it off.
 */
export const INTERRUPT_DETECTOR: Partial<TurnDetectorOptions> = {
  startMs: 240,
  ratio: 4,
  minLevel: 0.04,
};

export const DEFAULT_TURN_DETECTOR: TurnDetectorOptions = {
  startMs: 120,
  endSilenceMs: 650,
  minSpeechMs: 250,
  maxTurnMs: 45_000,
  ratio: 2.5,
  minLevel: 0.012,
  floorRiseMs: 30_000,
};

/**
 * What a frame did: 'start' — somebody began talking (the frames just before
 * it belong to the turn too); 'end' — they finished, send it; 'cancel' — it
 * was not a turn after all, drop it.
 */
export type TurnEvent = 'start' | 'end' | 'cancel';

export interface TurnDetector {
  /** One frame: its level (RMS) and how long it lasted. */
  push(level: number, frameMs: number): TurnEvent | null;
  /** Whether a turn is open. */
  readonly talking: boolean;
  /**
   * Open a turn now, as one that already has `speechMs` of talking in it:
   * for a turn somebody else noticed starting (talking over the assistant).
   */
  open(speechMs: number): void;
  /** How long the open turn has been quiet: 0 while they are talking. */
  readonly quietMs: number;
  /** Whether the open turn has enough talking in it to be sent. */
  readonly worthSending: boolean;
  /**
   * Give the pause the turn is in its own length, from somebody who knows
   * more than the levels do (turn-end.ts): the turn ends once it has been
   * quiet this long. Forgotten when they talk again, and with the turn.
   */
  endAfter(quietMs: number | null): void;
  /** Forget the open turn, keeping what was learned about the room. */
  reset(): void;
}

/** Once talking, a level this fraction of the threshold still counts: words trail off. */
const HOLD_FRACTION = 0.6;
/** How fast the background estimate falls to a quieter frame (per frame). */
const FLOOR_FALL = 0.3;

export function createTurnDetector(overrides: Partial<TurnDetectorOptions> = {}): TurnDetector {
  const options = { ...DEFAULT_TURN_DETECTOR, ...overrides };
  let floor = options.minLevel / options.ratio;
  let talking = false;
  /** Unbroken loud time while waiting for a turn to start. */
  let loudRun = 0;
  /** Since the turn opened: how long it has run, how much of it was loud, and the quiet at its end. */
  let turnMs = 0;
  let speechMs = 0;
  let quietRun = 0;
  /** The length given to this pause, if one was. */
  let pauseMs: number | null = null;

  const close = (): TurnEvent => {
    const event: TurnEvent = speechMs >= options.minSpeechMs ? 'end' : 'cancel';
    talking = false;
    loudRun = 0;
    pauseMs = null;
    return event;
  };

  return {
    get talking() {
      return talking;
    },
    get quietMs() {
      return talking ? quietRun : 0;
    },
    get worthSending() {
      return talking && speechMs >= options.minSpeechMs;
    },
    endAfter(ms) {
      if (talking) pauseMs = ms;
    },
    reset() {
      talking = false;
      loudRun = 0;
      pauseMs = null;
    },
    open(ms) {
      talking = true;
      loudRun = 0;
      turnMs = ms;
      speechMs = ms;
      quietRun = 0;
      pauseMs = null;
    },
    push(level, frameMs) {
      const threshold = Math.max(options.minLevel, floor * options.ratio);
      floor +=
        level < floor
          ? (level - floor) * FLOOR_FALL
          : (level - floor) * Math.min(1, frameMs / options.floorRiseMs);

      if (!talking) {
        // Quiet drains the count at half speed rather than emptying it:
        // speech dips between syllables, and a click still falls short.
        loudRun = level >= threshold ? loudRun + frameMs : Math.max(0, loudRun - frameMs / 2);
        if (loudRun < options.startMs) return null;
        talking = true;
        turnMs = loudRun;
        speechMs = loudRun;
        quietRun = 0;
        pauseMs = null;
        return 'start';
      }

      turnMs += frameMs;
      if (level >= threshold * HOLD_FRACTION) {
        speechMs += frameMs;
        quietRun = 0;
        pauseMs = null;
      } else {
        quietRun += frameMs;
      }
      if (quietRun >= (pauseMs ?? options.endSilenceMs) || turnMs >= options.maxTurnMs) {
        return close();
      }
      return null;
    },
  };
}

/** A frame's level: the root mean square of its samples. */
export function frameLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += (samples[i] as number) ** 2;
  return Math.sqrt(sum / samples.length);
}
