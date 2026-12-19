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
  /** This long above the threshold before it counts as talking: a click or a cough is not a turn. */
  startMs: number;
  /** This long quiet after talking ends the turn. */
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

export const DEFAULT_TURN_DETECTOR: TurnDetectorOptions = {
  startMs: 120,
  endSilenceMs: 900,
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

  const close = (): TurnEvent => {
    const event: TurnEvent = speechMs >= options.minSpeechMs ? 'end' : 'cancel';
    talking = false;
    loudRun = 0;
    return event;
  };

  return {
    get talking() {
      return talking;
    },
    reset() {
      talking = false;
      loudRun = 0;
    },
    push(level, frameMs) {
      const threshold = Math.max(options.minLevel, floor * options.ratio);
      floor +=
        level < floor
          ? (level - floor) * FLOOR_FALL
          : (level - floor) * Math.min(1, frameMs / options.floorRiseMs);

      if (!talking) {
        loudRun = level >= threshold ? loudRun + frameMs : 0;
        if (loudRun < options.startMs) return null;
        talking = true;
        turnMs = loudRun;
        speechMs = loudRun;
        quietRun = 0;
        return 'start';
      }

      turnMs += frameMs;
      if (level >= threshold * HOLD_FRACTION) {
        speechMs += frameMs;
        quietRun = 0;
      } else {
        quietRun += frameMs;
      }
      if (quietRun >= options.endSilenceMs || turnMs >= options.maxTurnMs) return close();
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
