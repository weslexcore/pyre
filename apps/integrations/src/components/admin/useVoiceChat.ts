// Talking with Pyre Agent instead of typing: the microphone side of the chat
// (SopAsk). While it is on, the chat listens, works out for itself when the
// person has finished a turn (lib/voice/turn-detector), sends the recording
// to be written down (/api/admin/voice-transcribe) and hands the words to the
// chat, which asks them as it would a typed question. The answer can be said
// back (/api/admin/voice-speak, a few sentences at a time).
//
// The person is shown and told what is going on, since they may not be
// looking. What the microphone hears is drawn as it arrives (`waveRef`), and
// each turn comes back with the recording that was sent, so the chat can let
// them play it. While the assistant works, a soft two-note cue repeats, and
// the chat can have a few words said over it (`say`: "Searching the web").
// The cue is only for the silence: it stops when the chat says the answer
// has begun (`cue` goes false) and when the person starts talking.
//
// Saying an answer does not need the microphone: `speak` works with voice
// off too (the button under an answer), through an AudioContext of its own
// made in that press.
//
// The person can talk over the assistant. While it is working (`hold`) or
// talking, the microphone is still heard, but through a stricter ear
// (INTERRUPT_DETECTOR), so that the assistant's own voice coming back through
// the microphone is not taken for the person's. A clear voice stops whatever
// is being said at once and becomes a turn like any other, marked as an
// interruption for the chat to act on. For a room where that is not wanted
// (people talking nearby while it answers) the microphone can be muted:
// nothing is heard, or sent, until it is unmuted.
//
// The microphone is live only while the chat is in front of the person:
// leaving the tab, closing the dock or leaving the page turns it off.
//
// Audio is read as raw samples through an AudioWorklet rather than recorded
// with MediaRecorder: the detector needs the levels anyway, and keeping the
// last moments before a turn starts means its first word is not clipped.
// The same AudioContext plays the spoken answer; it is created inside the
// tap that turns voice on, which is what lets a phone play sound later
// without another tap. Client-only.

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { readError } from '@/lib/client/api';
import { MAX_UTTERANCE_MS, VOICE_SAMPLE_RATE } from '@/lib/voice/limits';
import { speechPieces } from '@/lib/voice/speakable';
import { createTurnDetector, frameLevel, INTERRUPT_DETECTOR } from '@/lib/voice/turn-detector';
import { downsample, encodeWav, joinFrames, toBase64 } from '@/lib/voice/wav';

const TRANSCRIBE_URL = '/api/admin/voice-transcribe';
const SPEAK_URL = '/api/admin/voice-speak';

/** How much from before a turn starts is kept as its beginning. */
const PREROLL_MS = 600;
/** After the answer has been said, this long before listening again: the room is still ringing. */
const AFTER_SPEECH_MS = 300;
/** While the assistant works the cue sounds this often, the first one soon after the turn is sent. */
const CUE_FIRST_MS = 500;
const CUE_EVERY_MS = 3_000;
/** A few words said over the wait are at least this far apart. */
const SAY_GAP_MS = 2_500;
/** How many frames of the microphone's level the drawing shows: about two seconds. */
const WAVE_FRAMES = 96;

/** The recording a turn was written down from. */
export interface HeardClip {
  /** The WAV that was sent. */
  audio: Blob;
  seconds: number;
  /** It was said over the assistant, while it was working or talking. */
  interrupted: boolean;
}

/** Text as audio, from the speak route. */
async function fetchSpeech(
  context: AudioContext,
  text: string,
  speed: number
): Promise<AudioBuffer> {
  const res = await fetch(SPEAK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, speed }),
  });
  if (!res.ok) throw new Error(await readError(res));
  return context.decodeAudioData(await res.arrayBuffer());
}

/** The cue that the assistant is working: two short, quiet notes, the second higher. */
function playCue(context: AudioContext): void {
  const at = context.currentTime;
  [520, 660].forEach((frequency, i) => {
    const start = at + i * 0.14;
    const note = context.createOscillator();
    const volume = context.createGain();
    note.type = 'sine';
    note.frequency.value = frequency;
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.05, start + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.12);
    note.connect(volume);
    volume.connect(context.destination);
    note.start(start);
    note.stop(start + 0.13);
  });
}

/** The last couple of seconds of the microphone's level, newest on the right. */
function drawWave(canvas: HTMLCanvasElement, levels: number[], live: boolean): void {
  const pen = canvas.getContext('2d');
  if (!pen) return;
  const { width, height } = canvas;
  const step = width / WAVE_FRAMES;
  pen.clearRect(0, 0, width, height);
  pen.fillStyle = live ? 'rgb(125 211 252)' : 'rgb(255 255 255 / 0.25)';
  const from = WAVE_FRAMES - levels.length;
  levels.forEach((level, i) => {
    const tall = Math.max(2, Math.min(1, level * 8) * height);
    pen.fillRect((from + i) * step, (height - tall) / 2, Math.max(1, step - 1), tall);
  });
}

/**
 * What voice chat is doing: 'listening' for a turn, 'hearing' one,
 * 'transcribing' it, 'waiting' while the assistant answers, 'speaking' the
 * answer; 'muted' when the microphone is on but closed.
 */
export type VoiceStatus =
  | 'off'
  | 'starting'
  | 'muted'
  | 'listening'
  | 'hearing'
  | 'transcribing'
  | 'waiting'
  | 'speaking';

// Collects the microphone's 128-sample blocks into frames of about 20 ms
// and posts each to the page.
const CAPTURE_PROCESSOR = `
class PyreVoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(1024);
    this.filled = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    let at = 0;
    while (at < channel.length) {
      const take = Math.min(channel.length - at, this.frame.length - this.filled);
      this.frame.set(channel.subarray(at, at + take), this.filled);
      this.filled += take;
      at += take;
      if (this.filled === this.frame.length) {
        this.port.postMessage(this.frame.slice(0));
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('pyre-voice-capture', PyreVoiceCapture);
`;

interface Rig {
  context: AudioContext;
  stream: MediaStream | null;
  node: AudioWorkletNode | null;
  wakeLock: { release(): Promise<void> } | null;
}

function audioContextClass(): typeof AudioContext | null {
  const holder = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return holder.AudioContext ?? holder.webkitAudioContext ?? null;
}

/** Why the microphone could not be opened, in words for the person. */
export function microphoneError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Voice chat needs the microphone. Allow it for this site in your browser, then try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'NotReadableError') {
    return 'The microphone is in use by something else.';
  }
  return 'Voice chat could not start the microphone.';
}

interface Options {
  /** The assistant is answering: nothing is listened for until it has. */
  hold: boolean;
  /** Whether the wait is given a sound: the cue while the assistant works and has not begun its answer. */
  cue: boolean;
  /** How fast things are said, as a multiple of the voice's own pace. */
  speed: number;
  /** A finished turn, as words, with the recording they were written down from. */
  onHeard: (text: string, clip: HeardClip) => void;
  /** Something went wrong, in words for the person. */
  onError: (message: string) => void;
}

export interface VoiceChat {
  status: VoiceStatus;
  /** Turn voice on. Call it from the tap itself: the browser wants a gesture. */
  start: () => Promise<void>;
  stop: () => void;
  /**
   * Say an answer (markdown) aloud; resolves when it has been said or
   * stopped. Works with voice off too, when called from a press.
   */
  speak: (markdown: string) => Promise<void>;
  /** Whether an answer is being said right now. */
  speaking: boolean;
  stopSpeaking: () => void;
  /** The microphone closed without ending voice chat: nothing is heard until it is opened. */
  muted: boolean;
  setMuted: (muted: boolean) => void;
  /**
   * A few words said while the assistant works ("Searching the web"). Dropped
   * when something is already being said, when the last was a moment ago, or
   * when the wait is over by the time the audio is ready.
   */
  say: (text: string) => void;
  /** A canvas the microphone's level is drawn on as it is heard. */
  waveRef: RefObject<HTMLCanvasElement | null>;
}

export function useVoiceChat({ hold, cue, speed, onHeard, onError }: Options): VoiceChat {
  const [phase, setPhase] = useState<'off' | 'starting' | 'on'>('off');
  const [hearing, setHearing] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false);
  const waveRef = useRef<HTMLCanvasElement | null>(null);
  /** The words being said over the wait, if any; what was said before, by its words; when the last began. */
  const aside = useRef<AudioBufferSourceNode | null>(null);
  const phrases = useRef(new Map<string, Promise<AudioBuffer>>());
  const lastSaid = useRef(0);

  const rig = useRef<Rig | null>(null);
  /** For saying an answer with voice off: made in the press that asks for it, kept for the next. */
  const player = useRef<AudioContext | null>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  /** Goes up each time voice is turned on or off, so a start that lost the race lets go. */
  const run = useRef(0);
  /** Goes up each time a spoken answer is started or stopped. */
  const speech = useRef(0);
  const playing = useRef<AudioBufferSourceNode | null>(null);
  const holdRef = useRef(hold);
  holdRef.current = hold;
  const transcribingRef = useRef(false);
  const speakingRef = useRef(false);
  const quietUntil = useRef(0);
  const onHeardRef = useRef(onHeard);
  onHeardRef.current = onHeard;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const stopSpeaking = useCallback(() => {
    speech.current += 1;
    try {
      playing.current?.stop();
    } catch {
      // Already ended.
    }
    playing.current = null;
    try {
      aside.current?.stop();
    } catch {
      // Already ended.
    }
    aside.current = null;
    if (speakingRef.current) quietUntil.current = Date.now() + AFTER_SPEECH_MS;
    speakingRef.current = false;
    setSpeaking(false);
  }, []);

  const stop = useCallback(() => {
    run.current += 1;
    stopSpeaking();
    const current = rig.current;
    rig.current = null;
    if (current) {
      if (current.node) current.node.port.onmessage = null;
      current.node?.disconnect();
      for (const track of current.stream?.getTracks() ?? []) track.stop();
      void current.wakeLock?.release().catch(() => undefined);
      void current.context.close().catch(() => undefined);
    }
    phrases.current.clear();
    mutedRef.current = false;
    setMutedState(false);
    transcribingRef.current = false;
    setTranscribing(false);
    setHearing(false);
    setPhase('off');
  }, [stopSpeaking]);

  /** A finished turn: written down, and handed to the chat. */
  const send = useCallback(
    async (frames: Float32Array[], sampleRate: number, started: number, interrupted: boolean) => {
      transcribingRef.current = true;
      setTranscribing(true);
      try {
        const samples = downsample(joinFrames(frames), sampleRate, VOICE_SAMPLE_RATE);
        const rate = Math.min(sampleRate, VOICE_SAMPLE_RATE);
        const wav = encodeWav(samples, rate);
        const clip: HeardClip = {
          audio: new Blob([wav as BlobPart], { type: 'audio/wav' }),
          seconds: samples.length / rate,
          interrupted,
        };
        const res = await fetch(TRANSCRIBE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ audio: toBase64(wav) }),
        });
        if (run.current !== started) return;
        if (!res.ok) {
          const message = await readError(res);
          // Not set up, or not theirs to use: there is no point listening on.
          if (res.status === 503 || res.status === 401 || res.status === 403) stop();
          onErrorRef.current(message);
          return;
        }
        const { text } = (await res.json()) as { text?: string };
        if (run.current === started && text?.trim()) onHeardRef.current(text.trim(), clip);
      } catch {
        if (run.current === started) {
          onErrorRef.current(
            'Could not send what you said. Check your connection and say it again.'
          );
        }
      } finally {
        if (run.current === started) {
          transcribingRef.current = false;
          setTranscribing(false);
        }
      }
    },
    [stop]
  );

  const start = useCallback(async () => {
    if (rig.current) return;
    const Context = audioContextClass();
    if (
      !Context ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof AudioWorkletNode === 'undefined'
    ) {
      onErrorRef.current('This browser cannot do voice chat.');
      return;
    }
    const started = ++run.current;
    setPhase('starting');
    // Made and resumed inside the tap, so it may play the answer later.
    const context = new Context();
    const current: Rig = { context, stream: null, node: null, wakeLock: null };
    rig.current = current;
    void context.resume().catch(() => undefined);
    const letGo = () => {
      for (const track of current.stream?.getTracks() ?? []) track.stop();
      void context.close().catch(() => undefined);
    };

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      current.stream = stream;
      if (run.current !== started) return letGo();

      const moduleUrl = URL.createObjectURL(
        new Blob([CAPTURE_PROCESSOR], { type: 'application/javascript' })
      );
      try {
        await context.audioWorklet.addModule(moduleUrl);
      } finally {
        URL.revokeObjectURL(moduleUrl);
      }
      if (run.current !== started) return letGo();

      const node = new AudioWorkletNode(context, 'pyre-voice-capture');
      current.node = node;
      // Through a silent gain to the output: a node that leads nowhere is not run everywhere.
      const silent = context.createGain();
      silent.gain.value = 0;
      context.createMediaStreamSource(stream).connect(node);
      node.connect(silent);
      silent.connect(context.destination);

      const detector = createTurnDetector({ maxTurnMs: MAX_UTTERANCE_MS });
      // The stricter ear, for a voice over the assistant's.
      const interrupt = createTurnDetector(INTERRUPT_DETECTOR);
      /** The open turn began as an interruption, and is heard out whatever the assistant does. */
      let interrupting = false;
      const frameMs = (1024 / context.sampleRate) * 1000;
      let preroll: Float32Array[] = [];
      let turn: Float32Array[] = [];
      const levels: number[] = [];
      node.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (run.current !== started) return;
        const frame = event.data;
        const level = frameLevel(frame);
        const ignored =
          mutedRef.current || transcribingRef.current || Date.now() < quietUntil.current;
        levels.push(ignored ? 0 : level);
        if (levels.length > WAVE_FRAMES) levels.shift();
        if (waveRef.current) drawWave(waveRef.current, levels, !ignored);
        if (ignored) {
          if (detector.talking || turn.length > 0) {
            detector.reset();
            turn = [];
            setHearing(false);
          }
          interrupt.reset();
          interrupting = false;
          preroll = [];
          return;
        }
        // The assistant has the floor: only a clear voice over it is a turn.
        const guarded =
          (holdRef.current || speakingRef.current || aside.current !== null) && !interrupting;
        if (guarded) {
          if (detector.talking) {
            // A turn being said when the assistant started (a typed message went first).
            detector.reset();
            turn = [];
            setHearing(false);
          }
          preroll.push(frame);
          if (preroll.length * frameMs > PREROLL_MS) preroll.shift();
          if (interrupt.push(level, frameMs) !== 'start') return;
          interrupt.reset();
          interrupting = true;
          stopSpeaking();
          quietUntil.current = 0;
          detector.open(INTERRUPT_DETECTOR.startMs ?? 0);
          turn = preroll;
          preroll = [];
          setHearing(true);
          return;
        }
        const wasTalking = detector.talking;
        const happened = detector.push(level, frameMs);
        if (happened === 'start') {
          turn = [...preroll, frame];
          preroll = [];
          setHearing(true);
        } else if (wasTalking) {
          turn.push(frame);
          if (happened === 'end') void send(turn, context.sampleRate, started, interrupting);
          if (happened) {
            turn = [];
            interrupting = false;
            setHearing(false);
          }
        } else {
          preroll.push(frame);
          if (preroll.length * frameMs > PREROLL_MS) preroll.shift();
        }
      };

      // Hands-free on a phone: the screen stays on while voice is.
      const locks = (
        navigator as { wakeLock?: { request(type: 'screen'): Promise<Rig['wakeLock']> } }
      ).wakeLock;
      void locks
        ?.request('screen')
        .then((lock) => {
          if (run.current === started) current.wakeLock = lock;
          else void lock?.release().catch(() => undefined);
        })
        .catch(() => undefined);

      setPhase('on');
    } catch (error) {
      if (run.current !== started) return letGo();
      stop();
      onErrorRef.current(microphoneError(error));
    }
  }, [send, stop, stopSpeaking]);

  const setMuted = useCallback((next: boolean) => {
    mutedRef.current = next;
    setMutedState(next);
    // Closed at the source too, so the browser's own indicator agrees.
    for (const track of rig.current?.stream?.getAudioTracks() ?? []) track.enabled = !next;
  }, []);

  const speak = useCallback(
    async (markdown: string) => {
      const Context = audioContextClass();
      if (!rig.current && !player.current && Context) player.current = new Context();
      const context = rig.current?.context ?? player.current;
      const pieces = speechPieces(markdown);
      if (!context || pieces.length === 0) return;
      void context.resume().catch(() => undefined);
      stopSpeaking();
      const mine = ++speech.current;
      speakingRef.current = true;
      setSpeaking(true);

      const fetchPiece = (text: string) => fetchSpeech(context, text, speedRef.current);

      try {
        // The next piece is fetched while this one is being said.
        let next: Promise<AudioBuffer> | null = fetchPiece(pieces[0] as string);
        for (let i = 0; i < pieces.length && next; i++) {
          const buffer = await next;
          const following = pieces[i + 1];
          next = following ? fetchPiece(following) : null;
          // Stopped before it began: nothing more is fetched or said.
          next?.catch(() => undefined);
          if (speech.current !== mine) return;
          await new Promise<void>((resolve) => {
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(context.destination);
            source.onended = () => resolve();
            playing.current = source;
            source.start();
          });
          if (speech.current !== mine) return;
        }
      } catch (error) {
        if (speech.current === mine) {
          onErrorRef.current(
            `Could not say the answer aloud: ${error instanceof Error ? error.message : 'unknown error'}`
          );
        }
      } finally {
        if (speech.current === mine) {
          playing.current = null;
          quietUntil.current = Date.now() + AFTER_SPEECH_MS;
          speakingRef.current = false;
          setSpeaking(false);
        }
      }
    },
    [stopSpeaking]
  );

  const say = useCallback((text: string) => {
    const context = rig.current?.context;
    if (!context || speakingRef.current || aside.current) return;
    if (Date.now() - lastSaid.current < SAY_GAP_MS) return;
    lastSaid.current = Date.now();
    // The same few phrases come round again and again: each is fetched once.
    const key = `${speedRef.current}:${text}`;
    let audio = phrases.current.get(key);
    if (!audio) {
      audio = fetchSpeech(context, text, speedRef.current);
      phrases.current.set(key, audio);
      audio.catch(() => phrases.current.delete(key));
    }
    audio
      .then((buffer) => {
        // By now the answer may be here, or voice off: the words would be stale.
        if (rig.current?.context !== context || !holdRef.current) return;
        if (speakingRef.current || aside.current) return;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.onended = () => {
          if (aside.current === source) aside.current = null;
        };
        aside.current = source;
        source.start();
      })
      // A status nobody heard is no loss; the screen says it too.
      .catch(() => undefined);
  }, []);

  // The wait has a sound, so somebody not looking knows they were heard and
  // that the assistant is still at it.
  useEffect(() => {
    if (phase !== 'on' || !hold || !cue || hearing) return;
    const sound = () => {
      const context = rig.current?.context;
      if (context && !aside.current && !speakingRef.current) playCue(context);
    };
    const first = window.setTimeout(sound, CUE_FIRST_MS);
    const timer = window.setInterval(sound, CUE_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [phase, hold, cue, hearing]);

  // Off when the chat is no longer in front of the person, and with the island.
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden' && rig.current) stop();
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      stop();
      void player.current?.close().catch(() => undefined);
      player.current = null;
    };
  }, [stop]);

  const status: VoiceStatus =
    phase !== 'on'
      ? phase
      : hearing
        ? 'hearing'
        : transcribing
          ? 'transcribing'
          : speaking
            ? 'speaking'
            : hold
              ? 'waiting'
              : muted
                ? 'muted'
                : 'listening';

  return { status, start, stop, speak, speaking, stopSpeaking, muted, setMuted, say, waveRef };
}
