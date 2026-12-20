import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPEECH_VOICE,
  parseSpeechVoice,
  SPEECH_VOICE_CHOICES,
  SPEECH_VOICES,
} from './voices';

describe('speech voices', () => {
  it('names and describes every voice', () => {
    expect(Object.keys(SPEECH_VOICE_CHOICES)).toEqual([...SPEECH_VOICES]);
    expect(SPEECH_VOICES).toContain(DEFAULT_SPEECH_VOICE);
  });

  it('takes a voice it knows, and the default for anything else', () => {
    expect(parseSpeechVoice('onyx')).toBe('onyx');
    expect(parseSpeechVoice('Onyx')).toBe(DEFAULT_SPEECH_VOICE);
    expect(parseSpeechVoice('verse')).toBe(DEFAULT_SPEECH_VOICE);
    expect(parseSpeechVoice(null)).toBe(DEFAULT_SPEECH_VOICE);
    expect(parseSpeechVoice(3)).toBe(DEFAULT_SPEECH_VOICE);
  });
});
