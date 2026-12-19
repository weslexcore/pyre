// Talking with Pyre Agent instead of typing: the microphone side of the chat
// (SopAsk). While it is on, the chat listens, works out for itself when the
// person has finished a turn (lib/voice/turn-detector), sends the recording
// to be written down (/api/admin/voice-transcribe) and hands the words to the
// chat, which asks them as it would a typed question. The answer can be said
// back (/api/admin/voice-speak, a few sentences at a time).
//
// One side talks at a time. The microphone is ignored while a turn is being
// written down, while the assistant is answering (`hold`) and while the
// answer is being said aloud — the last so that the chat does not hear
// itself and answer its own voice.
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
import { createTurnDetector, frameLevel } from '@/lib/voice/turn-detector';
import { downsample, encodeWav, joinFrames, toBase64 } from '@/lib/voice/wav';

const TRANSCRIBE_URL = '/api/admin/voice-transcribe';
const SPEAK_URL = '/api/admin/voice-speak';

/** How much from before a turn starts is kept as its beginning. */
const PREROLL_MS = 400;
/** After the answer has been said, this long before listening again: the room is still ringing. */
const AFTER_SPEECH_MS = 300;

/**
 * What voice chat is doing: 'listening' for a turn, 'hearing' one,
 * 'transcribing' it, 'waiting' while the assistant answers, 'speaking' the
 * answer.
 */
export type VoiceStatus =
  | 'off'
  | 'starting'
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
  /** A finished turn, as words. */
  onHeard: (text: string) => void;
  /** Something went wrong, in words for the person. */
  onError: (message: string) => void;
}

export interface VoiceChat {
  status: VoiceStatus;
  /** Turn voice on. Call it from the tap itself: the browser wants a gesture. */
  start: () => Promise<void>;
  stop: () => void;
  /** Say an answer (markdown) aloud; resolves when it has been said or stopped. */
  speak: (markdown: string) => Promise<void>;
  stopSpeaking: () => void;
  /** An element whose --voice-level (0..1) follows the microphone, for a level meter. */
  meterRef: RefObject<HTMLSpanElement | null>;
}

export function useVoiceChat({ hold, onHeard, onError }: Options): VoiceChat {
  const [phase, setPhase] = useState<'off' | 'starting' | 'on'>('off');
  const [hearing, setHearing] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const meterRef = useRef<HTMLSpanElement | null>(null);

  const rig = useRef<Rig | null>(null);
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
    transcribingRef.current = false;
    setTranscribing(false);
    setHearing(false);
    setPhase('off');
  }, [stopSpeaking]);

  /** A finished turn: written down, and handed to the chat. */
  const send = useCallback(
    async (frames: Float32Array[], sampleRate: number, started: number) => {
      transcribingRef.current = true;
      setTranscribing(true);
      try {
        const samples = downsample(joinFrames(frames), sampleRate, VOICE_SAMPLE_RATE);
        const wav = encodeWav(samples, Math.min(sampleRate, VOICE_SAMPLE_RATE));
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
        if (run.current === started && text?.trim()) onHeardRef.current(text.trim());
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
      const frameMs = (1024 / context.sampleRate) * 1000;
      let preroll: Float32Array[] = [];
      let turn: Float32Array[] = [];
      node.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (run.current !== started) return;
        const frame = event.data;
        const level = frameLevel(frame);
        meterRef.current?.style.setProperty('--voice-level', Math.min(1, level * 10).toFixed(2));
        const ignored =
          holdRef.current ||
          transcribingRef.current ||
          speakingRef.current ||
          Date.now() < quietUntil.current;
        if (ignored) {
          if (detector.talking || turn.length > 0) {
            detector.reset();
            turn = [];
            setHearing(false);
          }
          preroll = [];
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
          if (happened === 'end') void send(turn, context.sampleRate, started);
          if (happened) {
            turn = [];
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
  }, [send, stop]);

  const speak = useCallback(
    async (markdown: string) => {
      const context = rig.current?.context;
      const pieces = speechPieces(markdown);
      if (!context || pieces.length === 0) return;
      stopSpeaking();
      const mine = ++speech.current;
      speakingRef.current = true;
      setSpeaking(true);

      const fetchPiece = async (text: string): Promise<AudioBuffer> => {
        const res = await fetch(SPEAK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        if (!res.ok) throw new Error(await readError(res));
        return context.decodeAudioData(await res.arrayBuffer());
      };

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

  // Off when the chat is no longer in front of the person, and with the island.
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden' && rig.current) stop();
    };
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      if (rig.current) stop();
    };
  }, [stop]);

  const status: VoiceStatus =
    phase !== 'on'
      ? phase
      : speaking
        ? 'speaking'
        : hold
          ? 'waiting'
          : transcribing
            ? 'transcribing'
            : hearing
              ? 'hearing'
              : 'listening';

  return { status, start, stop, speak, stopSpeaking, meterRef };
}
