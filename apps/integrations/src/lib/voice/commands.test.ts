import { describe, expect, it } from 'vitest';
import { isStopPhrase } from './commands';

describe('isStopPhrase', () => {
  it('knows a request to stop however it was written down', () => {
    for (const heard of ['Stop.', 'stop!', 'Okay, stop.', 'Never mind.', "That's enough", 'WAIT']) {
      expect(isStopPhrase(heard), heard).toBe(true);
    }
  });

  it('leaves a question that only starts that way', () => {
    for (const heard of [
      'Stop the pump how?',
      'Wait, who is on tomorrow?',
      'Cancel my shift',
      '',
    ]) {
      expect(isStopPhrase(heard), heard).toBe(false);
    }
  });
});
