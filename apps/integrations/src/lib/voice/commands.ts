// The few things said over the assistant that are an instruction to it and
// not a question for it: "stop", "never mind". Talking over an answer with
// one of these ends the answer and asks nothing. Pure; client-bundle-safe.

const STOP_PHRASES = new Set([
  'stop',
  'stop it',
  'stop talking',
  'stop there',
  'please stop',
  'ok stop',
  'okay stop',
  'cancel',
  'cancel that',
  'never mind',
  'nevermind',
  'quiet',
  'be quiet',
  'enough',
  'that is enough',
  'thats enough',
  'hold on',
  'wait',
  'shh',
  'shush',
]);

/** Whether what was heard is only a request to stop. */
export function isStopPhrase(heard: string): boolean {
  const said = heard
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return STOP_PHRASES.has(said);
}
