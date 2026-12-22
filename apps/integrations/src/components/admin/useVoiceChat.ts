// Talking with Pyre Agent instead of typing: the microphone side of the chat
// (SopAsk). While it is on, the chat listens, works out for itself when the
// person has finished a turn (lib/voice/turn-detector), sends the recording
// to be written down (/api/admin/voice-transcribe) and hands the words to the
// chat, which asks them as it would a typed question. The answer can be said
// back (/api/admin/voice-speak, a few sentences at a time).
//
// The person is shown and told what is going on, since they may not be
// looking. A turn no words could be made out in says so (`notice`), and
// each turn comes back with the recording that was sent, so the chat can let
// them play it. While the assistant works, a soft two-note cue repeats, and
// the chat can have a few words said over it (`say`: "Searching the web").
// The cue is only for the silence: it stops when the chat says the answer
// has begun (`cue` goes false) and when the person starts talking.
//
// The words are shown as they are said (`heard`): while a turn is open, what
// there is of it so far is written down again every second or so, one request
// at a time, further apart as the turn gets longer. That is for the eye only;
// what is asked is the whole turn, written down once.
//
// Handing over is kept short. As soon as the person pauses, the turn so far
// is sent to be written down, without waiting to know the pause is the end:
// if they talk on it is dropped, and if they do not the words are already
// here, or on their way, when the turn ends. Those words also say how long to
// wait (lib/voice/turn-end): a finished sentence ends the turn sooner, one
// left hanging is given longer.
//
// An answer is said while it is still being written (`speakStream`): its
// sentences are handed over as they are finished, and the voice starts on
// the first while the rest is on its way.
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
// Or the person can take the floor by hand (`pushToTalk`): held down, the
// microphone is open whether muted or not, everything said is one turn
// however long they pause, and letting go sends it. Nothing listens for
// the end of a turn meanwhile, so they are never cut off, and whatever the
// assistant was saying stops as they press, so they are never talked over.
// Let go, the microphone goes back to how it was, muted or listening.
//
// Voice chat goes on with the tab out of sight: on a phone the person can
// switch to another app and keep talking, and hear the answer, as on a call.
// The browser's audio session is set to play and record (navigator.
// audioSession, where there is one: Safari), which is what keeps a phone
// from silencing the page in the background. A button held as the page goes
// out of sight is let go for them. Only a voice chat left idle out of sight
// for long ends by itself. A page the agent opens for them does not end it
// either (SopAsk, PyreAgentDock).
//
// Audio is read as raw samples through an AudioWorklet rather than recorded
// with MediaRecorder: the detector needs the levels anyway, and keeping the
// last moments before a turn starts means its first word is not clipped.
// The same AudioContext plays the spoken answer; it is created inside the
// tap that turns voice on, which is what lets a phone play sound later
// without another tap. Client-only.

import { useCallback, useEffect, useRef, useState } from 'react';
import { readError } from '@/lib/client/api';
import { MAX_UTTERANCE_MS, VOICE_SAMPLE_RATE } from '@/lib/voice/limits';
import { speechGroup, speechPieces } from '@/lib/voice/speakable';
import { createTurnDetector, frameLevel, INTERRUPT_DETECTOR } from '@/lib/voice/turn-detector';
import { pauseFor } from '@/lib/voice/turn-end';
import type { SpeechVoice } from '@/lib/voice/voices';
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
/** The words so far are asked for this long after the last time, or this share of the turn's length if that is longer. */
const DRAFT_EVERY_MS = 900;
const DRAFT_SHARE = 0.1;
/** Quiet this long, a turn is sent to be written down in case the pause is its end. */
const EARLY_AFTER_MS = 250;
/** Out of sight with nothing said either way for this long, voice chat ends: it was left on. */
const IDLE_AWAY_MS = 30_000;
/** How often that is checked while out of sight. */
const IDLE_CHECK_MS = 5_000;
/** "Didn't catch that" stays up this long, unless the person talks again first. */
const NOTICE_MS = 6_000;
/**
 * A press of the microphone this long is push to talk; shorter, it is a tap
 * (mute and unmute). The turn is collected from the moment it goes down, but
 * the assistant is only stopped, and the turn only shown, once it is a hold.
 */
export const PUSH_HOLD_MS = 250;
/** A transcript with none of these has no words in it. */
const WORDS = /[\p{L}\p{N}]/u;

/** The recording a turn was written down from. */
export interface HeardClip {
  /** The WAV that was sent. */
  audio: Blob;
  seconds: number;
  /** It was said over the assistant, while it was working or talking. */
  interrupted: boolean;
}

/** What the transcribe route made of a recording: its words, or why not. */
type Words = { ok: true; text: string } | { ok: false; status: number; message: string };

/** A recording sent to be written down; throws when the connection fails or it is dropped. */
async function fetchWords(wav: Uint8Array, signal?: AbortSignal): Promise<Words> {
  const res = await fetch(TRANSCRIBE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ audio: toBase64(wav) }),
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) return { ok: false, status: res.status, message: await readError(res) };
  const { text } = (await res.json()) as { text?: string };
  return { ok: true, text: text ?? '' };
}

/** A turn sent to be written down at a pause, before the pause was known to be its end. */
interface EarlyWords {
  wav: Uint8Array;
  seconds: number;
  words: Promise<Words>;
  drop: AbortController;
}

/** An answer being said as it is written. */
export interface SpeechStream {
  /** More to say, in order: whole sentences (lib/voice/speakable's speechFeed). */
  add(sentences: string[]): void;
  /** Nothing more is coming: it ends once what it has is said. */
  end(): void;
  /** Resolves when it has all been said, or it was stopped. */
  finished: Promise<void>;
}

/** The one being said now, as the hook holds it. */
interface OpenSpeech {
  stream: SpeechStream;
  cancel(): void;
}

/** Text as audio, from the speak route. */
async function fetchSpeech(
  context: AudioContext,
  text: string,
  speed: number,
  voice: SpeechVoice
): Promise<AudioBuffer> {
  const res = await fetch(SPEAK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, speed, voice }),
  });
  if (!res.ok) throw new Error(await readError(res));
  return context.decodeAudioData(await res.arrayBuffer());
}

/** A recording as the WAV the transcribe route takes. */
function toWav(frames: Float32Array[], sampleRate: number): { wav: Uint8Array; seconds: number } {
  const samples = downsample(joinFrames(frames), sampleRate, VOICE_SAMPLE_RATE);
  const rate = Math.min(sampleRate, VOICE_SAMPLE_RATE);
  return { wav: encodeWav(samples, rate), seconds: samples.length / rate };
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

type AudioSessionType = 'auto' | 'playback' | 'play-and-record';

/**
 * What the page's sound is to the phone (Safari's Audio Session API; a no-op
 * elsewhere). 'play-and-record' while voice chat is on and 'playback' while
 * an answer is read aloud keep it going with the browser in the background;
 * the default, 'auto', lets it be silenced there.
 */
function setAudioSession(type: AudioSessionType): void {
  const session = (navigator as { audioSession?: { type: AudioSessionType } }).audioSession;
  if (!session) return;
  try {
    session.type = type;
  } catch {
    // Not one this browser takes.
  }
}

/** Hands-free on a phone: the screen stays on while voice is. The browser lets go of this whenever the tab is hidden. */
function keepAwake(rig: Rig, current: () => boolean): void {
  const locks = (navigator as { wakeLock?: { request(type: 'screen'): Promise<Rig['wakeLock']> } })
    .wakeLock;
  void locks
    ?.request('screen')
    .then((lock) => {
      if (current()) rig.wakeLock = lock;
      else void lock?.release().catch(() => undefined);
    })
    .catch(() => undefined);
}

/** The held-down turn, as the open microphone handles it. */
interface PushControls {
  press(): void;
  /** `send`: the turn is sent; otherwise it is dropped. */
  release(send: boolean): void;
}

interface Options {
  /** The assistant is answering: nothing is listened for until it has. */
  hold: boolean;
  /** Whether the wait is given a sound: the cue while the assistant works and has not begun its answer. */
  cue: boolean;
  /** How fast things are said, as a multiple of the voice's own pace. */
  speed: number;
  /** Which voice things are said in. */
  voice: SpeechVoice;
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
  /**
   * Say an answer as it is written: whatever was being said makes way, and
   * what is added is said in order, starting as soon as there is a sentence.
   * Null when this browser has nothing to play it with.
   */
  speakStream: () => SpeechStream | null;
  /** Whether an answer is being said right now. */
  speaking: boolean;
  stopSpeaking: () => void;
  /** The microphone closed without ending voice chat: nothing is heard until it is opened. */
  muted: boolean;
  setMuted: (muted: boolean) => void;
  /**
   * Push to talk. `true` opens the microphone (muted or not) and starts a
   * turn that only ends when this is called with `false`, which sends it;
   * `cancel` drops it instead. Whatever was being said stops on press.
   */
  pushToTalk: (down: boolean, cancel?: boolean) => void;
  /** The microphone is held open by pushToTalk. */
  pushing: boolean;
  /**
   * A few words said while the assistant works ("Searching the web"). Dropped
   * when something is already being said, when the last was a moment ago, or
   * when the wait is over by the time the audio is ready.
   */
  say: (text: string) => void;
  /** The words of the turn being said, as far as they have been made out; empty between turns. */
  heard: string;
  /** Why the last turn came to nothing ("Didn't catch that"), for a few seconds; empty otherwise. */
  notice: string;
}

export function useVoiceChat({ hold, cue, speed, voice, onHeard, onError }: Options): VoiceChat {
  const [phase, setPhase] = useState<'off' | 'starting' | 'on'>('off');
  const [hearing, setHearing] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false);
  /** When something was last heard or said, for ending a voice chat left on out of sight. */
  const activeAt = useRef(0);
  const [pushing, setPushing] = useState(false);
  const pushingRef = useRef(false);
  /** Set by the open microphone: how a press reaches the turn it is collecting. */
  const push = useRef<PushControls | null>(null);
  /** Goes up with each turn sent, so only the latest one's end says writing down is over. */
  const sends = useRef(0);
  const [heard, setHeard] = useState('');
  /** The request for the words so far, while one is out, and when the last went. */
  const draft = useRef<AbortController | null>(null);
  const draftedAt = useRef(0);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);
  /** The words being said over the wait, if any; what was said before, by its words; when the last began. */
  const aside = useRef<AudioBufferSourceNode | null>(null);
  const phrases = useRef(new Map<string, Promise<AudioBuffer>>());
  const lastSaid = useRef(0);

  const rig = useRef<Rig | null>(null);
  /** For saying an answer with voice off: made in the press that asks for it, kept for the next. */
  const player = useRef<AudioContext | null>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  /** Goes up each time voice is turned on or off, so a start that lost the race lets go. */
  const run = useRef(0);
  /** Goes up each time a spoken answer is started or stopped. */
  const speech = useRef(0);
  const playing = useRef<AudioBufferSourceNode | null>(null);
  /** What is being said, or waiting for more to say. */
  const openSpeech = useRef<OpenSpeech | null>(null);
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
    openSpeech.current?.cancel();
    openSpeech.current = null;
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
    if (!rig.current) setAudioSession('auto');
  }, []);

  /** No more words for the open turn: a request still out is dropped. */
  const endDraft = useCallback(() => {
    draft.current?.abort();
    draft.current = null;
  }, []);

  /** The open turn's words so far, written down to be shown. A failure is no loss: the whole turn is sent at its end. */
  const draftWords = useCallback(async (frames: Float32Array[], sampleRate: number) => {
    const mine = new AbortController();
    draft.current = mine;
    draftedAt.current = Date.now();
    try {
      const res = await fetch(TRANSCRIBE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio: toBase64(toWav(frames, sampleRate).wav), partial: true }),
        signal: mine.signal,
      });
      if (!res.ok) return;
      const { text } = (await res.json()) as { text?: string };
      if (draft.current === mine && text?.trim()) setHeard(text.trim());
    } catch {
      // Dropped, or the connection was: the next one may do better.
    } finally {
      if (draft.current === mine) draft.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    run.current += 1;
    stopSpeaking();
    endDraft();
    setHeard('');
    setNotice('');
    const current = rig.current;
    rig.current = null;
    if (current) {
      if (current.node) current.node.port.onmessage = null;
      current.node?.disconnect();
      for (const track of current.stream?.getTracks() ?? []) track.stop();
      void current.wakeLock?.release().catch(() => undefined);
      void current.context.close().catch(() => undefined);
      setAudioSession('auto');
    }
    phrases.current.clear();
    push.current = null;
    pushingRef.current = false;
    setPushing(false);
    mutedRef.current = false;
    setMutedState(false);
    transcribingRef.current = false;
    setTranscribing(false);
    setHearing(false);
    setPhase('off');
  }, [stopSpeaking, endDraft]);

  /**
   * A finished turn: written down, and handed to the chat. `early` is the
   * turn as it was sent when the pause began, which is the whole of it: its
   * words are used, or waited for, rather than asked for again.
   */
  const send = useCallback(
    async (
      frames: Float32Array[],
      sampleRate: number,
      started: number,
      interrupted: boolean,
      early: EarlyWords | null
    ) => {
      const mine = ++sends.current;
      transcribingRef.current = true;
      setTranscribing(true);
      // The words so far stay up until the finished ones take their place in the chat.
      endDraft();
      try {
        const { wav, seconds } = early ?? toWav(frames, sampleRate);
        const clip: HeardClip = {
          audio: new Blob([wav as BlobPart], { type: 'audio/wav' }),
          seconds,
          interrupted,
        };
        // Sent early and lost on the way, or not made out: asked once more.
        const heard = early
          ? await early.words
              .then(
                (words) => words,
                () => null
              )
              .then((words) => (words?.ok ? words : fetchWords(wav)))
          : await fetchWords(wav);
        if (run.current !== started) return;
        if (!heard.ok) {
          // Not set up, or not theirs to use: there is no point listening on.
          if (heard.status === 503 || heard.status === 401 || heard.status === 403) stop();
          if (heard.status === 502)
            setNotice('Something went wrong writing that down. Say it again?');
          else onErrorRef.current(heard.message);
          return;
        }
        if (WORDS.test(heard.text)) onHeardRef.current(heard.text.trim(), clip);
        else setNotice("Didn't catch that. Say it again?");
      } catch {
        if (run.current === started) {
          onErrorRef.current(
            'Could not send what you said. Check your connection and say it again.'
          );
        }
      } finally {
        if (run.current === started && sends.current === mine) {
          transcribingRef.current = false;
          setTranscribing(false);
          // A turn being held down shows its own words.
          if (!pushingRef.current) setHeard('');
        }
      }
    },
    [stop, endDraft]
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
    activeAt.current = Date.now();
    // Set before the context is made: it is what lets it go on in the background.
    setAudioSession('play-and-record');
    // Made and resumed inside the tap, so it may play the answer later.
    const context = new Context();
    const current: Rig = { context, stream: null, node: null, wakeLock: null };
    rig.current = current;
    void context.resume().catch(() => undefined);
    // A phone call or another app's sound can stop it: it takes up again when it may.
    context.onstatechange = () => {
      if (rig.current !== current || context.state === 'running' || context.state === 'closed')
        return;
      void context.resume().catch(() => undefined);
    };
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
      /** The open turn as sent at the pause it is in, if it has been. */
      let early: EarlyWords | null = null;
      const dropEarly = () => {
        early?.drop.abort();
        early = null;
      };
      /**
       * The person has paused: the turn so far is written down now. If the
       * pause is the end, these are its words; meanwhile they are shown, and
       * say how long the pause should be.
       */
      const sendEarly = () => {
        endDraft();
        const drop = new AbortController();
        const { wav, seconds } = toWav(turn, context.sampleRate);
        const mine: EarlyWords = { wav, seconds, drop, words: fetchWords(wav, drop.signal) };
        early = mine;
        mine.words
          .then((heard) => {
            if (early !== mine || run.current !== started || !heard.ok) return;
            if (heard.text.trim()) setHeard(heard.text.trim());
            detector.endAfter(pauseFor(heard.text));
          })
          // Dropped, or lost: the turn's end asks again.
          .catch(() => undefined);
      };
      /** The open turn came to nothing: its words go too. */
      const dropTurn = () => {
        detector.reset();
        turn = [];
        dropEarly();
        endDraft();
        setHeard('');
        setHearing(false);
      };
      node.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (run.current !== started) return;
        const frame = event.data;
        if (pushingRef.current) {
          // Held down: all of it is the turn, pauses included, until let go.
          turn.push(frame);
          if (turn.length * frameMs >= MAX_UTTERANCE_MS) {
            // As long as one turn can be: sent, and the next one begins.
            void send(turn, context.sampleRate, started, interrupting, null);
            turn = [];
            interrupting = false;
          }
          if (
            !draft.current &&
            Date.now() - draftedAt.current >=
              Math.max(DRAFT_EVERY_MS, turn.length * frameMs * DRAFT_SHARE)
          ) {
            void draftWords([...turn], context.sampleRate);
          }
          return;
        }
        const level = frameLevel(frame);
        const ignored =
          mutedRef.current || transcribingRef.current || Date.now() < quietUntil.current;
        if (ignored) {
          if (detector.talking || turn.length > 0) dropTurn();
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
            dropTurn();
          }
          preroll.push(frame);
          if (preroll.length * frameMs > PREROLL_MS) preroll.shift();
          if (interrupt.push(level, frameMs) !== 'start') return;
          interrupt.reset();
          interrupting = true;
          activeAt.current = Date.now();
          stopSpeaking();
          quietUntil.current = 0;
          detector.open(INTERRUPT_DETECTOR.startMs ?? 0);
          turn = preroll;
          draftedAt.current = Date.now();
          preroll = [];
          setNotice('');
          setHearing(true);
          return;
        }
        const wasTalking = detector.talking;
        const happened = detector.push(level, frameMs);
        if (happened === 'start') {
          activeAt.current = Date.now();
          turn = [...preroll, frame];
          draftedAt.current = Date.now();
          preroll = [];
          setNotice('');
          setHearing(true);
        } else if (wasTalking) {
          turn.push(frame);
          if (happened === 'end') {
            void send(turn, context.sampleRate, started, interrupting, early);
            early = null;
          }
          if (happened) {
            if (happened !== 'end') dropTurn();
            turn = [];
            interrupting = false;
            setHearing(false);
          } else if (detector.quietMs === 0) {
            // Talking again: what was sent at the pause is not the whole turn.
            if (early) dropEarly();
          } else if (detector.quietMs >= EARLY_AFTER_MS) {
            if (!early && detector.worthSending) sendEarly();
          }
          if (
            !happened &&
            !early &&
            !draft.current &&
            Date.now() - draftedAt.current >=
              Math.max(DRAFT_EVERY_MS, turn.length * frameMs * DRAFT_SHARE)
          ) {
            void draftWords([...turn], context.sampleRate);
          }
        } else {
          preroll.push(frame);
          if (preroll.length * frameMs > PREROLL_MS) preroll.shift();
        }
      };

      /** Until the press is a hold, it may yet be a tap. */
      let holding: number | undefined;
      /** The press became a hold: the assistant was stopped and the turn shown. */
      let held = false;
      push.current = {
        press() {
          if (pushingRef.current) return;
          // Over the assistant, the turn is an interruption, as when talked over.
          if (holdRef.current || speakingRef.current || aside.current !== null) interrupting = true;
          quietUntil.current = 0;
          dropEarly();
          endDraft();
          // A turn already being said carries on; otherwise the moment before the press starts it.
          if (!detector.talking) turn = preroll;
          preroll = [];
          detector.reset();
          interrupt.reset();
          pushingRef.current = true;
          draftedAt.current = Date.now();
          held = false;
          holding = window.setTimeout(() => {
            if (run.current !== started || !pushingRef.current) return;
            held = true;
            stopSpeaking();
            setPushing(true);
            setNotice('');
            setHearing(true);
          }, PUSH_HOLD_MS);
        },
        release(keep) {
          if (!pushingRef.current) return;
          window.clearTimeout(holding);
          pushingRef.current = false;
          setPushing(false);
          const said = turn;
          turn = [];
          if (keep && held && said.length > 0) {
            void send(said, context.sampleRate, started, interrupting, null);
          } else {
            endDraft();
            setHeard('');
          }
          interrupting = false;
          detector.reset();
          setHearing(false);
        },
      };

      keepAwake(current, () => run.current === started);
      setPhase('on');
    } catch (error) {
      if (run.current !== started) return letGo();
      stop();
      onErrorRef.current(microphoneError(error));
    }
  }, [send, stop, stopSpeaking, endDraft, draftWords]);

  const setMuted = useCallback((next: boolean) => {
    mutedRef.current = next;
    setMutedState(next);
    // Closed at the source too, so the browser's own indicator agrees.
    for (const track of rig.current?.stream?.getAudioTracks() ?? []) {
      track.enabled = !next || pushingRef.current;
    }
  }, []);

  const pushToTalk = useCallback((down: boolean, cancel = false) => {
    const controls = push.current;
    if (!controls) return;
    if (down) {
      controls.press();
      for (const track of rig.current?.stream?.getAudioTracks() ?? []) track.enabled = true;
      return;
    }
    controls.release(!cancel);
    for (const track of rig.current?.stream?.getAudioTracks() ?? []) {
      track.enabled = !mutedRef.current;
    }
  }, []);

  const speakStream = useCallback((): SpeechStream | null => {
    const Context = audioContextClass();
    if (!rig.current && !player.current && Context) player.current = new Context();
    const context = rig.current?.context ?? player.current;
    if (!context) return null;
    stopSpeaking();
    // Read aloud with voice off: it goes on if the person switches app meanwhile.
    if (!rig.current) setAudioSession('playback');
    void context.resume().catch(() => undefined);
    const mine = ++speech.current;
    const current = () => speech.current === mine;

    const waiting: string[] = [];
    let ended = false;
    let first = true;
    /** The next thing to say has been sent for and not yet begun. */
    let fetching = false;
    /** Set while the voice has nothing to say and is waiting for more. */
    let wake: (() => void) | null = null;
    const nudge = () => {
      wake?.();
      wake = null;
    };
    /** Talking, or about to; between sentences still being written it is not. */
    const mark = (talking: boolean) => {
      if (!current() || speakingRef.current === talking) return;
      if (!talking) quietUntil.current = Date.now() + AFTER_SPEECH_MS;
      activeAt.current = Date.now();
      speakingRef.current = talking;
      setSpeaking(talking);
    };

    /** The audio of the next thing to say, once there is something; null when there will not be. */
    const next = async (): Promise<AudioBuffer | null> => {
      while (waiting.length === 0) {
        if (ended || !current()) return null;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      if (!current()) return null;
      const text = speechGroup(waiting, first);
      first = false;
      fetching = true;
      mark(true);
      return fetchSpeech(context, text, speedRef.current, voiceRef.current);
    };

    const finished = (async () => {
      try {
        // The next piece is fetched while this one is being said.
        let coming = next();
        while (true) {
          const buffer = await coming;
          if (!buffer || !current()) return;
          fetching = false;
          coming = next();
          // Stopped before it began: nothing more is said.
          coming.catch(() => undefined);
          // A few words said over the wait make way for the answer.
          try {
            aside.current?.stop();
          } catch {
            // Already ended.
          }
          aside.current = null;
          await new Promise<void>((resolve) => {
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(context.destination);
            source.onended = () => resolve();
            playing.current = source;
            source.start();
          });
          if (!current()) return;
          playing.current = null;
          // Nothing ready to follow: the floor is open until there is.
          if (!fetching) mark(false);
        }
      } catch (error) {
        if (current()) {
          onErrorRef.current(
            `Could not say the answer aloud: ${error instanceof Error ? error.message : 'unknown error'}`
          );
        }
      } finally {
        if (current()) {
          ended = true;
          waiting.length = 0;
          playing.current = null;
          openSpeech.current = null;
          mark(false);
          if (!rig.current) setAudioSession('auto');
        }
      }
    })();

    const stream: SpeechStream = {
      add(sentences) {
        if (ended || !current() || sentences.length === 0) return;
        waiting.push(...sentences);
        nudge();
      },
      end() {
        ended = true;
        nudge();
      },
      finished,
    };
    openSpeech.current = {
      stream,
      cancel() {
        ended = true;
        waiting.length = 0;
        nudge();
      },
    };
    return stream;
  }, [stopSpeaking]);

  const speak = useCallback(
    async (markdown: string) => {
      const pieces = speechPieces(markdown);
      if (pieces.length === 0) return;
      const stream = speakStream();
      if (!stream) return;
      stream.add(pieces);
      stream.end();
      await stream.finished;
    },
    [speakStream]
  );

  const say = useCallback((text: string) => {
    const context = rig.current?.context;
    if (!context || speakingRef.current || aside.current) return;
    if (Date.now() - lastSaid.current < SAY_GAP_MS) return;
    lastSaid.current = Date.now();
    // The same few phrases come round again and again: each is fetched once.
    const key = `${voiceRef.current}:${speedRef.current}:${text}`;
    let audio = phrases.current.get(key);
    if (!audio) {
      audio = fetchSpeech(context, text, speedRef.current, voiceRef.current);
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

  // Out of sight it goes on: only one left idle there ends. Back in sight,
  // the screen is kept on again, and a microphone the phone took away for
  // good meanwhile is asked for again. Off with the island.
  useEffect(() => {
    let idle: number | undefined;
    const onVisibility = () => {
      window.clearInterval(idle);
      const current = rig.current;
      if (!current) return;
      if (document.visibilityState === 'hidden') {
        // Out of sight with the button held: let go for them, and what they said goes.
        push.current?.release(true);
        activeAt.current = Date.now();
        idle = window.setInterval(() => {
          const busy = holdRef.current || speakingRef.current || transcribingRef.current;
          if (busy) activeAt.current = Date.now();
          else if (Date.now() - activeAt.current >= IDLE_AWAY_MS) stop();
        }, IDLE_CHECK_MS);
        return;
      }
      const tracks = current.stream?.getAudioTracks() ?? [];
      if (tracks.some((track) => track.readyState === 'ended')) {
        const wasMuted = mutedRef.current;
        stop();
        void start().then(() => setMuted(wasMuted));
      } else {
        void current.context.resume().catch(() => undefined);
        keepAwake(current, () => rig.current === current);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(idle);
      stop();
      void player.current?.close().catch(() => undefined);
      player.current = null;
    };
  }, [start, stop, setMuted]);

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

  return {
    status,
    start,
    stop,
    speak,
    speakStream,
    speaking,
    stopSpeaking,
    muted,
    setMuted,
    pushToTalk,
    pushing,
    say,
    heard,
    notice,
  };
}
