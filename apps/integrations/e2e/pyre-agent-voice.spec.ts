// Voice chat with Pyre Agent, with a microphone that plays a recording.
// A browser under test has no microphone to open (headless Chromium's
// getUserMedia never settles on macOS, whatever its fake-device switches
// say), so the page's getUserMedia is replaced with a stream made by Web
// Audio: quiet, and something speech-shaped whenever the test has the person
// talk. Everything after that is the app's own: the capture worklet,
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
 * Give the page a microphone. It hears quiet until the test has the person
 * talk (`say`), so nothing depends on how long the page took to get there.
 */
async function fakeMicrophone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const open = async (): Promise<MediaStream> => {
      const context = new AudioContext();
      void context.resume();
      const microphone = context.createMediaStreamDestination();
      Object.assign(window, { __microphone: microphone });
      return microphone.stream;
    };
    // On the prototype: WebKit does not let the instance's own be replaced.
    Object.defineProperty(MediaDevices.prototype, 'getUserMedia', {
      configurable: true,
      value: open,
    });
  });
}

/**
 * The person talks: a moment of quiet, then `stretches` of a second and a
 * half of a voice-like sound (a low pitch with harmonics, rising and falling
 * a few times a second as syllables do) with two seconds of quiet between
 * them. Resolves once it has all been heard.
 */
async function say(page: Page, stretches = 1): Promise<void> {
  await page.waitForFunction(() => '__microphone' in window);
  await page.evaluate((count) => {
    const LEAD_S = 1;
    const VOICE_S = 1.5;
    const PAUSE_S = 2;
    const microphone = (window as unknown as { __microphone: MediaStreamAudioDestinationNode })
      .__microphone;
    const { context } = microphone;
    const rate = context.sampleRate;
    const seconds = LEAD_S + count * VOICE_S + (count - 1) * PAUSE_S;
    const buffer = context.createBuffer(1, Math.round(rate * seconds), rate);
    const samples = buffer.getChannelData(0);
    for (let stretch = 0; stretch < count; stretch++) {
      const from = Math.round(rate * (LEAD_S + stretch * (VOICE_S + PAUSE_S)));
      for (let i = from; i < from + Math.round(rate * VOICE_S); i++) {
        const t = (i - from) / rate;
        const pitch = 140 + 40 * Math.sin(2 * Math.PI * 0.7 * t);
        const syllable = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
        let s = 0;
        for (let h = 1; h <= 8; h++) s += Math.sin(2 * Math.PI * pitch * h * t) / h;
        samples[i] = 0.35 * syllable * s;
      }
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(microphone);
    return new Promise<void>((resolve) => {
      source.onended = () => resolve();
      source.start();
    });
  }, stretches);
}

/** The page goes out of sight (another tab, or another app on a phone), or comes back. */
function look(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  return page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    Object.defineProperty(document, 'hidden', { configurable: true, value: value === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

test.use({ storageState: ADMIN.storageState as string });

/**
 * Answer the two voice routes; what each was sent is collected. A turn still
 * being said is written down as the first words of what it will be. `heard`
 * is what each finished recording, in order, is written down as (the last one repeats),
 * and the audio of anything said lasts `speechSeconds`.
 */
async function answerVoiceRoutes(page: Page, heard: string | string[], speechSeconds = 0.5) {
  const transcripts = Array.isArray(heard) ? heard : [heard];
  const recordings: Buffer[] = [];
  const partials: string[] = [];
  const said: string[] = [];
  const speeds: number[] = [];
  const voices: (string | undefined)[] = [];
  await page.route('**/api/admin/voice-transcribe', async (route) => {
    const { audio, partial } = route.request().postDataJSON() as {
      audio: string;
      partial?: boolean;
    };
    if (partial) {
      const whole = transcripts[Math.min(recordings.length, transcripts.length - 1)] as string;
      partials.push(whole.split(' ').slice(0, 3).join(' '));
      await route.fulfill({ json: { text: partials.at(-1) } });
      return;
    }
    recordings.push(Buffer.from(audio, 'base64'));
    const text = transcripts[Math.min(recordings.length, transcripts.length) - 1] as string;
    await route.fulfill({ json: { text } });
  });
  await page.route('**/api/admin/voice-speak', async (route) => {
    const sent = route.request().postDataJSON() as {
      text: string;
      speed?: number;
      voice?: string;
    };
    said.push(sent.text);
    if (sent.speed !== undefined) speeds.push(sent.speed);
    voices.push(sent.voice);
    // Silence, but real audio: long enough to see the chat say it.
    await route.fulfill({
      contentType: 'audio/wav',
      body: wav(new Float32Array(Math.round(16_000 * speechSeconds)), 16_000),
    });
  });
  return { recordings, partials, said, speeds, voices };
}

test.describe('voice chat with Pyre Agent', () => {
  test('talking sends the turn when the person pauses, and the answer is said back', async ({
    page,
    marker,
  }) => {
    const question = `When was the left tub last shocked ${marker}`;
    const answer = `It was **shocked on Monday** ${marker}. See [the log](/admin/water).`;
    await eve.script(marker, [{ answer }]);
    const { recordings, said } = await answerVoiceRoutes(page, question);
    await fakeMicrophone(page);

    await open(page, '/admin/water');
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    await expect(dock).toBeVisible();

    const mic = dock.getByRole('button', { name: 'Voice chat', exact: true });
    const bar = dock.getByTestId('voice-bar');
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toHaveCount(0);
    await dock.getByLabel('Your question').fill('a draft being typed');

    // One press. Everything after it happens without another.
    await mic.click();
    await expect(bar).toBeVisible();
    // The panel takes the text box's place: chat options (files), the microphone, spoken replies, the way out.
    await expect(dock.getByLabel('Your question')).toBeHidden();
    await expect(dock.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
    for (const name of ['Chat options', 'Mute microphone', 'Spoken replies', 'End voice chat']) {
      await expect(bar.getByRole('button', { name })).toBeVisible();
    }

    // The words show over the microphone while they are still being said.
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    const talking = say(page);
    await expect(bar.getByTestId('voice-heard')).toHaveText(/^When was the\s*$/, {
      timeout: 15_000,
    });

    await talking;

    // The turn was heard, ended by the pause, and asked as a question.
    await expect(dock.locator('.ask-bubble', { hasText: question })).toBeVisible({
      timeout: 20_000,
    });
    await expect(bar.getByTestId('voice-heard')).toHaveCount(0);
    // The spoken question carries the recording it was written down from.
    await expect(dock.getByRole('button', { name: 'Play what was heard' })).toHaveText(
      /Heard · \ds/
    );
    await expect(dock.getByText(`shocked on Monday ${marker}`)).toBeVisible({ timeout: 30_000 });
    const [session] = await eve.knowledgeSessions(marker);
    // Asked by voice, to be said back: the assistant is told to keep it short and spoken.
    expect(session?.messages[0]).toContain('will be read aloud');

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
    // The panel shows its state as pictures, not sentences. (The closed Chat
    // options menu inside it has headings, which nobody sees.)
    await expect(bar.locator('p').filter({ visible: true })).toHaveCount(0);

    // The microphone closes and opens without ending voice chat.
    const mute = bar.getByRole('button', { name: 'Mute microphone' });
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await expect(bar).toHaveAttribute('data-voice-status', 'muted');
    await mute.click();
    await expect(bar).toHaveAttribute('data-voice-status', 'listening');

    // Looking at another tab for a moment does not end it either.
    await look(page, 'hidden');
    await look(page, 'visible');
    await expect(bar).toHaveAttribute('data-voice-status', 'listening');

    // Closing the window does not hang up; ending it from the launcher does.
    await dock.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dock).toBeHidden();
    await expect(page.getByRole('button', { name: 'Pyre Agent (voice chat on)' })).toBeVisible();
    await page
      .getByRole('group', { name: 'Voice chat' })
      .getByRole('button', { name: 'End voice chat' })
      .click();
    await expect(page.getByRole('group', { name: 'Voice chat' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Pyre Agent', exact: true }).click();
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toHaveCount(0);
  });

  test('voice chat goes on with the window closed, with mute and end on the launcher', async ({
    page,
    marker,
  }) => {
    const question = `Is the cold plunge clean ${marker}`;
    await eve.script(marker, [{ answer: `It was cleaned today ${marker}.` }]);
    const { said } = await answerVoiceRoutes(page, question);
    await fakeMicrophone(page);

    await open(page, '/admin/water');
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    await dock.getByRole('button', { name: 'Voice chat', exact: true }).click();
    await expect(dock.getByTestId('voice-bar')).toBeVisible();
    // No buttons over the launcher's place while the window has its own.
    const controls = page.getByRole('group', { name: 'Voice chat' });
    await expect(controls).toHaveCount(0);

    await dock.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dock).toBeHidden();
    const launcher = page.getByRole('button', { name: /^Pyre Agent/ });
    await expect(launcher).toHaveAccessibleName('Pyre Agent (voice chat on)');
    const mute = controls.getByRole('button', { name: 'Mute microphone' });
    const end = controls.getByRole('button', { name: 'End voice chat' });
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await expect(end).toBeVisible();

    // The question is heard and the answer said, all behind the closed window.
    await say(page);
    await expect.poll(() => said, { timeout: 45_000 }).toEqual([`It was cleaned today ${marker}.`]);
    await expect(dock).toBeHidden();

    // Mute and unmute from the launcher.
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await expect(launcher).toHaveAccessibleName('Pyre Agent (voice chat muted)');
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await expect(launcher).toHaveAccessibleName('Pyre Agent (voice chat on)');

    // The window, opened again, shows the same voice chat and what was said.
    await launcher.click();
    await expect(controls).toHaveCount(0);
    await expect(dock.getByTestId('voice-bar')).toBeVisible();
    await expect(dock.locator('.ask-bubble', { hasText: question })).toBeVisible();

    // Ended from the launcher, it is over: the window comes back to typing.
    await dock.getByRole('button', { name: 'Close', exact: true }).click();
    await end.click();
    await expect(controls).toHaveCount(0);
    await expect(launcher).not.toHaveAccessibleName(/voice chat/);
    await launcher.click();
    await expect(dock.getByTestId('voice-bar')).toHaveCount(0);
    await expect(dock.getByLabel('Your question')).toBeVisible();
  });

  test('voice chat goes on out of sight: heard and answered while in another app', async ({
    page,
    marker,
  }) => {
    const question = `Is the sauna at temperature ${marker}`;
    await eve.script(marker, [{ answer: `It is at temperature ${marker}.` }]);
    const { recordings, said } = await answerVoiceRoutes(page, question);
    await fakeMicrophone(page);

    await open(page, '/admin/water');
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    await dock.getByRole('button', { name: 'Voice chat', exact: true }).click();
    const bar = dock.getByTestId('voice-bar');
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });

    // Off to another app: the microphone stays open and the answer is still said.
    await look(page, 'hidden');
    await say(page);
    await expect.poll(() => said, { timeout: 45_000 }).toEqual([`It is at temperature ${marker}.`]);
    expect(recordings).toHaveLength(1);

    // Back again, it is still on and listening.
    await look(page, 'visible');
    await expect(dock.locator('.ask-bubble', { hasText: question })).toBeVisible();
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
  });

  test('voice chat left idle out of sight ends after 30 seconds', async ({ page }) => {
    await answerVoiceRoutes(page, 'unused');
    await fakeMicrophone(page);
    // The page's clock is the test's to wind on: nobody sits out the half-minute.
    await page.clock.install();

    await open(page, '/admin/water');
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    const mic = dock.getByRole('button', { name: 'Voice chat', exact: true });
    await mic.click();
    const bar = dock.getByTestId('voice-bar');
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    // Muted, so nothing is heard: it sits idle.
    const mute = bar.getByRole('button', { name: 'Mute microphone' });
    await mute.click();
    await expect(bar).toHaveAttribute('data-voice-status', 'muted');

    await look(page, 'hidden');
    // Still on short of the half-minute; over at the first check past it.
    await page.clock.fastForward(25_000);
    await expect(bar).toBeVisible();
    await page.clock.fastForward(10_000);
    await expect(bar).toHaveCount(0);
    await look(page, 'visible');
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
  });

  test('holding the microphone down is push to talk: one turn, pauses and all, sent on letting go', async ({
    page,
    marker,
  }) => {
    const question = `Book the tubs for Friday then email Sam ${marker}`;
    await eve.script(marker, [{ answer: `Booked ${marker}.` }]);
    const { recordings } = await answerVoiceRoutes(page, question);
    await fakeMicrophone(page);

    await open(page, '/admin/water');
    const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
    await page.getByRole('button', { name: 'Pyre Agent' }).click();
    await dock.getByRole('button', { name: 'Voice chat', exact: true }).click();
    const bar = dock.getByTestId('voice-bar');
    const mic = bar.getByRole('button', { name: 'Mute microphone' });
    await expect(bar).toHaveAttribute('data-voice-status', 'listening');

    // Muted first: a tap still mutes.
    await mic.click();
    await expect(mic).toHaveAttribute('aria-pressed', 'true');

    // Held down while muted: the microphone opens, and stays one turn through the pause.
    const box = await mic.boundingBox();
    if (!box) throw new Error('no microphone button');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(mic).toHaveAttribute('data-pushing', 'true');
    await expect(bar).toHaveAttribute('data-voice-status', 'hearing');
    // Two stretches with a long pause between: hands-free, that is two turns.
    await say(page, 2);
    expect(recordings).toHaveLength(0);
    await page.mouse.up();

    // Let go: sent as one recording, asked, and the microphone is muted again.
    await expect(dock.locator('.ask-bubble', { hasText: question })).toBeVisible({
      timeout: 20_000,
    });
    expect(recordings).toHaveLength(1);
    const seconds = ((recordings[0] as Buffer).length - 44) / 2 / 16_000;
    expect(seconds).toBeGreaterThan(4.5);
    await expect(mic).not.toHaveAttribute('data-pushing', 'true');
    await expect(mic).toHaveAttribute('aria-pressed', 'true');
  });

  test('with spoken replies off the answer is text only, and the choice is kept', async ({
    page,
    marker,
  }) => {
    const question = `Who is on tomorrow ${marker}`;
    const answer = `Sam opens ${marker}.`;
    await eve.script(marker, [{ answer }]);
    const { said } = await answerVoiceRoutes(page, question);
    await fakeMicrophone(page);

    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Voice chat', exact: true }).click();
    const bar = main.getByTestId('voice-bar');
    const spoken = bar.getByRole('button', { name: 'Spoken replies' });
    await expect(spoken).toHaveAttribute('aria-pressed', 'true');
    await spoken.click();
    await expect(spoken).toHaveAttribute('aria-pressed', 'false');

    await say(page);
    await expect(main.getByText(answer)).toBeVisible({ timeout: 40_000 });
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    expect(said).toEqual([]);

    // Its own button ends it and brings the text box back; the choice of text only is remembered.
    await bar.getByRole('button', { name: 'End voice chat' }).click();
    await expect(bar).toHaveCount(0);
    await expect(main.getByLabel('Your question')).toBeVisible();
    await main.getByLabel('Your question').fill('typing again');
    await expect(main.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await open(page, '/admin/ask');
    await main.getByRole('button', { name: 'Voice chat', exact: true }).click();
    await expect(
      main.getByTestId('voice-bar').getByRole('button', { name: 'Spoken replies' })
    ).toHaveAttribute('aria-pressed', 'false');
  });

  test('words that cannot be made out are said to be, where the words appear', async ({
    page,
    marker,
  }) => {
    const question = `Say that once more ${marker}`;
    await eve.script(marker, [{ answer: `Once more ${marker}.` }]);
    const { recordings } = await answerVoiceRoutes(page, ['', question]);
    await fakeMicrophone(page);

    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Voice chat', exact: true }).click();
    const bar = main.getByTestId('voice-bar');
    const notice = bar.getByTestId('voice-notice');
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    await say(page);
    await expect(notice).toHaveText("Didn't catch that. Say it again?", { timeout: 15_000 });
    // Nothing was asked, and it is still listening: said again, it goes.
    expect(recordings).toHaveLength(1);
    await expect(main.locator('.ask-bubble')).toHaveCount(0);
    await say(page);
    await expect(main.locator('.ask-bubble', { hasText: question })).toBeVisible({
      timeout: 20_000,
    });
    await expect(notice).toHaveCount(0);
  });

  test('talking over the answer being said stops it and asks what was said', async ({
    page,
    marker,
  }) => {
    const first = `First spoken question ${marker}`;
    const second = `And a second one ${marker}`;
    await eve.script(marker, [
      { answer: `A long answer ${marker}.` },
      { answer: `The follow-up answer ${marker}.` },
    ]);
    // The answer takes thirty seconds to say; the person talks again over it.
    const { recordings, said } = await answerVoiceRoutes(page, [first, second], 30);
    await fakeMicrophone(page);

    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Voice chat', exact: true }).click();
    const bar = main.getByTestId('voice-bar');
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    await say(page);
    await expect(main.getByText(`A long answer ${marker}.`)).toBeVisible({ timeout: 30_000 });
    await expect(bar).toHaveAttribute('data-voice-status', 'speaking', { timeout: 10_000 });

    // Nothing is pressed: the voice over it is the interruption.
    await say(page);
    await expect(main.locator('.ask-bubble', { hasText: second })).toBeVisible({
      timeout: 30_000,
    });
    await expect(main.getByText(`The follow-up answer ${marker}.`)).toBeVisible({
      timeout: 30_000,
    });
    expect(recordings).toHaveLength(2);
    expect(said.slice(0, 2)).toEqual([
      `A long answer ${marker}.`,
      `The follow-up answer ${marker}.`,
    ]);
    const session = await eve.knowledgeSession(marker);
    expect((await eve.session(session.id)).messages).toHaveLength(2);
  });

  test('talking over an answer still being written stops it and asks next', async ({
    page,
    marker,
  }) => {
    const first = `Start something long ${marker}`;
    const second = `Actually this instead ${marker}`;
    await eve.script(marker, [
      { answer: 'never arrives', hold: { partial: `Working on it ${marker}` } },
      { answer: `The instead answer ${marker}.` },
    ]);
    await answerVoiceRoutes(page, [first, second]);
    await fakeMicrophone(page);

    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Voice chat', exact: true }).click();
    await expect(main.getByTestId('voice-bar')).toHaveAttribute('data-voice-status', 'listening', {
      timeout: 15_000,
    });
    await say(page);
    await expect(main.getByText(`Working on it ${marker}`)).toBeVisible({ timeout: 30_000 });

    // The second thing said stops the first answer and is asked in its place.
    await say(page);
    await expect(main.getByText(`The instead answer ${marker}.`)).toBeVisible({
      timeout: 30_000,
    });
    await expect(main.getByText('Stopped', { exact: true })).toBeVisible();
    const session = await eve.knowledgeSession(marker);
    const view = await eve.session(session.id);
    expect(view.cancels).toHaveLength(1);
    expect(view.messages).toHaveLength(2);
  });

  test('the answer is said as it is written, a sentence at a time', async ({ page, marker }) => {
    const question = `Tell me about the tubs ${marker}`;
    const first = `The left tub is at 7.4 ${marker}.`;
    const second = `And the right one is closed ${marker}.`;
    await eve.script(marker, [
      { answer: `${first} ${second}`, hold: { partial: `${first} And the right` } },
    ]);
    const { recordings, said } = await answerVoiceRoutes(page, question);
    await fakeMicrophone(page);

    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: 'Voice chat', exact: true }).click();
    const bar = main.getByTestId('voice-bar');
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    await say(page);

    // Still being written: the sentence that is whole is said, the one that is not waits.
    await expect.poll(() => said, { timeout: 40_000 }).toEqual([first]);
    const session = await eve.knowledgeSession(marker);
    // The turn was sent to be written down once: at the pause, not again at its end.
    expect(recordings).toHaveLength(1);

    await eve.release(session.id);
    await expect.poll(() => said, { timeout: 20_000 }).toEqual([first, second]);
    // Said once: the finished answer is not read out again from the top.
    await expect(bar).toHaveAttribute('data-voice-status', 'listening', { timeout: 15_000 });
    expect(said).toHaveLength(2);
  });

  test('under an answer: read it aloud at a chosen speed, and copy it as markdown', async ({
    page,
    marker,
  }) => {
    const answer = `It was **shocked on Monday** ${marker}.\n\n- Left tub\n- Right tub`;
    await eve.script(marker, [{ answer }]);
    const { said, speeds } = await answerVoiceRoutes(page, 'unused', 20);
    await page.addInitScript(() => {
      const holder = window as unknown as { copied: string[] };
      holder.copied = [];
      Object.defineProperty(Clipboard.prototype, 'writeText', {
        configurable: true,
        value: async (text: string) => {
          holder.copied.push(text);
        },
      });
    });

    // Typed, with voice chat off: no microphone is involved.
    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await main.getByLabel('Your question').fill(`When was it shocked ${marker}?`);
    await main.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(main.getByText(`shocked on Monday ${marker}`)).toBeVisible({ timeout: 30_000 });
    const session = await eve.knowledgeSession(marker);
    expect(session.messages[0]).not.toContain('will be read aloud');

    const actions = main.getByTestId('reply-actions');
    // It says so for a second and a half: the page watches for it, from before
    // the click, so a slow moment out here cannot miss it.
    const copied = page.waitForFunction(() =>
      document.querySelector('[data-testid="reply-actions"] [aria-label="Copied"]')
    );
    await actions.getByRole('button', { name: 'Copy as markdown' }).click();
    await copied;
    expect(await page.evaluate(() => (window as unknown as { copied: string[] }).copied)).toEqual([
      answer,
    ]);

    await actions.getByRole('button', { name: 'Read aloud' }).click();
    const stop = actions.getByRole('button', { name: 'Stop reading' });
    await expect(stop).toBeVisible();
    await expect
      .poll(() => said)
      .toEqual([`It was shocked on Monday ${marker}. Left tub. Right tub.`]);
    expect(speeds).toEqual([1]);

    // The speed sits beside it while it reads, and is used from the next thing said.
    await actions.getByRole('button', { name: /Speech speed/ }).click();
    await expect(actions.getByRole('button', { name: 'Speech speed: 1.25 times' })).toBeVisible();
    await stop.click();
    await expect(actions.getByRole('button', { name: 'Read aloud' })).toBeVisible();
    await actions.getByRole('button', { name: 'Read aloud' }).click();
    await expect.poll(() => speeds).toEqual([1, 1.25]);
  });

  test('the voice is chosen on the settings page, tried there, and used from then on', async ({
    page,
    marker,
  }) => {
    await eve.script(marker, [{ answer: `It was shocked on Monday ${marker}.` }]);
    const { said, voices } = await answerVoiceRoutes(page, 'unused', 20);

    await open(page, '/admin/ask/settings');
    const settings = page.getByRole('main');
    await expect(settings.getByRole('radio', { name: /Alloy/ })).toBeChecked();

    // Trying one says the sample in it, and does not choose it.
    await settings.getByRole('button', { name: 'Preview Onyx' }).click();
    await expect(settings.getByRole('button', { name: 'Stop Onyx' })).toBeVisible();
    await expect.poll(() => voices).toEqual(['onyx']);
    expect(said[0]).toContain('Pyre Agent');
    await settings.getByRole('button', { name: 'Stop Onyx' }).click();
    await expect(settings.getByRole('button', { name: 'Preview Onyx' })).toBeVisible();
    await expect(settings.getByRole('radio', { name: /Alloy/ })).toBeChecked();

    await settings.getByRole('radio', { name: /Sage/ }).check();

    // Kept for next time, and what an answer is read aloud in.
    await open(page, '/admin/ask/settings');
    await expect(page.getByRole('main').getByRole('radio', { name: /Sage/ })).toBeChecked();
    await open(page, '/admin/ask');
    const main = page.getByRole('main');
    await main.getByLabel('Your question').fill(`When was it shocked ${marker}?`);
    await main.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(main.getByText(`shocked on Monday ${marker}`)).toBeVisible({ timeout: 30_000 });
    await main.getByTestId('reply-actions').getByRole('button', { name: 'Read aloud' }).click();
    await expect.poll(() => voices).toEqual(['onyx', 'sage']);
  });

  // The agent showing the person a page must not hang up on them: from the
  // full page the chat moves into the dock, on a phone its window closes.
  for (const from of ['the full page', 'the dock'] as const) {
    test(`voice chat carries on when the agent opens a page, from ${from}`, async ({
      page,
      isMobile,
      marker,
    }) => {
      test.setTimeout(90_000);
      const first = `Show me the schedule ${marker}`;
      const second = `And who is on ${marker}`;
      await eve.script(marker, [
        {
          calls: [{ tool: 'open_page', input: { url: '/admin/schedule?view=week' } }],
          answer: `The schedule is open ${marker}.`,
        },
        { answer: `Sam is on ${marker}.` },
      ]);
      const { said } = await answerVoiceRoutes(page, [first, second]);
      await fakeMicrophone(page);

      const launcher = page.getByRole('button', { name: 'Pyre Agent' });
      const dock = page.getByRole('dialog', { name: 'Pyre Agent' });
      await open(page, from === 'the dock' ? '/admin/water' : '/admin/ask');
      if (from === 'the dock') await launcher.click();
      const chat = from === 'the dock' ? dock : page.getByRole('main');
      await chat.getByRole('button', { name: 'Voice chat', exact: true }).click();
      await expect(chat.getByTestId('voice-bar')).toHaveAttribute(
        'data-voice-status',
        'listening',
        { timeout: 15_000 }
      );
      await say(page);

      await expect(page).toHaveURL(/\/admin\/schedule\?view=week/, { timeout: 30_000 });
      if (isMobile) {
        // The window steps aside for the page; its button says the microphone is on.
        await expect(dock).toBeHidden();
        await expect(page.getByRole('button', { name: 'Pyre Agent (voice chat on)' })).toBeVisible({
          timeout: 15_000,
        });
      } else {
        await expect(dock.getByTestId('voice-bar')).toBeVisible({ timeout: 15_000 });
      }
      // The answer is still said, and the next thing said is still heard,
      // whether or not the microphone was reopened for the move.
      await expect
        .poll(() => said, { timeout: 30_000 })
        .toContain(`The schedule is open ${marker}.`);
      await say(page);
      await expect.poll(() => said, { timeout: 30_000 }).toContain(`Sam is on ${marker}.`);
      if (isMobile) await launcher.click();
      await expect(dock.locator('.ask-bubble', { hasText: second })).toBeVisible();
      await expect(dock.getByTestId('voice-bar')).toBeVisible();

      // Closing the window by hand leaves it on; the launcher's button hangs up.
      await dock.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(page.getByRole('button', { name: /voice chat on/ })).toBeVisible();
      await page
        .getByRole('group', { name: 'Voice chat' })
        .getByRole('button', { name: 'End voice chat' })
        .click();
      await expect(page.getByRole('button', { name: /voice chat on/ })).toHaveCount(0);
      await launcher.click();
      await expect(dock.getByTestId('voice-bar')).toHaveCount(0);
    });
  }
});
