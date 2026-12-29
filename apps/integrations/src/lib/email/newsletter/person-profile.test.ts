import { describe, expect, it } from 'vitest';
import { nameEmail } from './person-profile';

const journeys = new Map([['welcome', 'Welcome series']]);
const send = { template: 'journey', journey_id: null, subject: null };

describe('nameEmail', () => {
  it('goes by the subject, with where the email came from beside it', () => {
    expect(
      nameEmail({ ...send, journey_id: 'welcome', subject: 'Hello from Pyre' }, journeys)
    ).toEqual({ title: 'Hello from Pyre', from: 'Welcome series' });
    expect(nameEmail({ ...send, template: 'newsletter', subject: 'June' }, journeys)).toEqual({
      title: 'June',
      from: 'Newsletter',
    });
  });

  it('goes by the kind of email when the log has no subject', () => {
    expect(nameEmail({ ...send, template: 'confirmation' }, journeys)).toEqual({
      title: 'Booking confirmation',
      from: null,
    });
  });

  it('still names an email whose template or journey is gone', () => {
    expect(nameEmail({ ...send, template: 'old-notice' }, journeys).title).toBe('old notice');
    expect(nameEmail({ ...send, journey_id: 'retired' }, journeys).title).toBe('retired');
  });
});
