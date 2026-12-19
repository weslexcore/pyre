// Voice chat with Pyre Agent, with a microphone that plays a recording.
// A browser under test has no microphone to open (headless Chromium's
// getUserMedia never settles on macOS, whatever its fake-device switches
// say), so the page's getUserMedia is replaced with a stream made by Web
// Audio: a second of quiet, a second and a half of something speech-shaped,
// then quiet. Everything after that is the app's own: the capture worklet,
// the turn detector, the WAV it sends. Nothing is pressed after the
// microphone button: the chat has to notice the turn start and end by itself
// (lib/voice/turn-detector), send it to be written down, ask what came back,
// and say the answer.
//
// The suite has no model, so the two voice routes are answered by the test:
// the recording that reaches /api/admin/voice-transcribe is checked for being
// the WAV file the route takes, and /api/admin/voice-speak is given a real
// (silent) audio file to play. The routes themselves are covered by
// src/pages/api/admin/voice.test.ts.

import type { Page } from '@playwright/test';
import { eve, expect, test } from './pyre-agent-helpers';
import { ADMIN } from './roles';
import { open } from './test';

/** 16-bit mono PCM as a WAV file. */
function wav(samples: Float32Array, rate: number): Buffer {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => {
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 0x7fff), 44 + i * 2);
  });
  return out;
}

/**
 * Give the page a microphone. Each time it is opened it hears: quiet, then a
 * voice-like sound (a low pitch with harmonics, rising and falling a few
 * times a second as syllables do), then quiet for as long as it stays open.
 */
async function fakeMicrophone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const QUIET_S = 1;
    const VOICE_S = 1.5;
    const open = async (): Promise<MediaStream> => {
      const context = new AudioContext();
      void context.resume();
      const rate = context.sampleRate;
      const buffer = context.createBuffer(1, Math.round(rate * (QUIET_S + VOICE_S)), rate);
      const samples = buffer.getChannelData(0);
      for (let i = Math.round(rate * QUIET_S); i < samples.length; i++) {
        const t = i / rate - QUIET_S;
        const pitch = 140 + 40 * Math.sin(2 * Math.PI * 0.7 * t);
        const syllable = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
        let s = 0;
        for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * pitch * h * t) / h;
        samples[i] = 0.35 * syllable * s;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      const microphone = context.createMediaStreamDestination();
      source.connect(microphone);
      source.start();
      return microphone.stream;
    };
    // On the prototype: WebKit does not let the instance's own be replaced.
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', {
      configurable: true,
      value: open,
    });
  });
}

test.use({ storageState: ADMIN.storageState as string });

/** Answer the two voice routes; what each was sent is collected. */
async function answerVoiceRoutes(page: Page, heard: string) {
  const recordings: Buffer[] = [];
  const said: string[] = [];
  await page.route('**/api/admin/voice-transcribe', async (route) => {
    const { audio } = route.request().postDataJSON() as { audio: string };
    recordings.push(Buffer.from(audio, 'base64'));
    await route.fulfill({ json: { text: heard } });
  });
  await page.route('**/api/admin/voice-speak', async (route) => {
    said.push((route.request().postDataJSON() as { text: string }).text);
    // Half a second of silence: long enough to see the chat say it.
    await route.fulfill({
      contentType: 'audio/wav',
      body: wav(new Float32Array(8_000), 16_000),
    });
  });
  return { recordings, said };
}

test.describe('voice chat with Pyre Agent', () => {
  test.beforeEach(async ({ page }) => {
    await fakeMicrophone(page);
  });

  test('talking sends the turn when the person pauses, and the answer is said back', async ({
    page,
    marker,
  }) => {
    const question = `When was the left tub last shocked ${marker}`;
    const answer = `It was **shocked on Monday** ${marker}. See [the log](/admin/water).`;
    await eve.script(marker, [{ answer }]);
    const { recordings, said } = await answerVoiceRoutes(page, question);

    await open(page, '/admin/water');
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    await expect(dock).toBeVisible();

    const mic = dock.getByRole('button', { name: 'Voice chat' });
    const bar = dock.getByTestId('voice-bar');
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toHaveCount(0);
    await dock.getByLabel('Your question').fill('a draft being typed');

    // One press. Everything after it happens without another.
    await mic.click();
    await expect(mic).toHaveAttribute('aria-pressed', 'true');
    await expect(bar).toBeVisible();

    // The turn was heard, ended by the pause, and asked as a question.
    await expect(dock.getByText(question)).toBeVisible({ timeout: 20_000 });
    await expect(dock.getByText(`shocked on Monday ${marker}`)).toBeVisible({ timeout: 30_000 });
    expect(await eve.knowledgeSessions(marker)).toHaveLength(1);

    // What was sent to be written down: one WAV file, 16 kHz mono, holding
    // the sound, a moment before it and the quiet after it.
    expect(recordings).toHaveLength(1);
    const sent = recordings[0] as Buffer;
    expect(sent.subarray(0, 4).toString()).toBe('RIFF');
    expect(sent.readUInt32LE(24)).toBe(16_000);
    expect(sent.readUInt16LE(22)).toBe(1);
    const seconds = (sent.length - 44) / 2 / 16_000;
    expect(seconds).toBeGreaterThan(1.5);
    expect(seconds).toBeLessThan(4);

    // The answer was said as sentences, not as markdown, and then it listens again.
    await expect
      .poll(() => said, { timeout: 15_000 })
      .toEqual([`It was shocked on Monday ${marker}. See the log.`]);
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    // The draft was not what was said, and is still there.
    await expect(dock.getByLabel('Your question')).toHaveValue('a draft being typed');

    // Closing the window turns the microphone off.
    await dock.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toHaveCount(0);
  });

  test('with spoken replies off the answer is text only, and the choice is kept', async ({
    page,
    marker,
  }) => {
    const question = `Who is on tomorrow ${marker}`;
    const answer = `Sam opens ${marker}.`;
    await eve.script(marker, [{ answer }]);
    const { said } = await answerVoiceRoutes(page, question);

    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Voice chat' }).click();
    const bar = main.getByTestId('voice-bar');
    const spoken = bar.getByRole('button', { name: 'Spoken replies' });
    await expect(spoken).toHaveAttribute('aria-pressed', 'true');
    await spoken.click();
    await expect(spoken).toHaveAttribute('aria-pressed', 'false');

    await expect(main.getByText(answer)).toBeVisible({ timeout: 40_000 });
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    expect(said).toEqual([]);

    // The microphone's button turns it off; the choice of text only is remembered.
    await main.getByRole('button', { name: 'Voice chat' }).click();
    await expect(bar).toHaveCount(0);
    await open(page, '/admin/ask');
    await main.getByRole('button', { name: 'Voice chat' }).click();
    await expect(
      main.getByTestId('voice-bar').getByRole('button', { name: 'Spoken replies' })
    ).toHaveAttribute('aria-pressed', 'false');
  });
});
