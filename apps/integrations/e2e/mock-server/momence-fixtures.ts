// Momence v1 Events feed for the mock server: two upcoming sessions and a
// special event, dated relative to now so they never go stale.

import { daysFromNow } from '@pyre/e2e-utils/server';

export function momenceEvents() {
  return [
    {
      id: 900001,
      title: 'Social Sauna',
      dateTime: daysFromNow(1, 22),
      duration: 90,
      tags: [{ name: 'social' }],
      location: 'Pyre Sauna',
    },
    {
      id: 900002,
      title: 'Guided Session',
      dateTime: daysFromNow(2, 23),
      duration: 75,
      tags: [{ name: 'guided' }],
      location: 'Pyre Sauna',
    },
    {
      id: 900003,
      title: 'E2E Full Moon Sauna',
      description: 'Drums, tea and a long, slow heat.\n\nBring a towel.',
      dateTime: daysFromNow(9, 23),
      duration: 120,
      tags: ['Special Event'],
      location: 'Pyre Sauna',
      image1: 'https://events.e2e.test/full-moon.png',
    },
    // The same event again, later.
    {
      id: 900004,
      title: 'E2E Full Moon Sauna',
      description: 'Drums, tea and a long, slow heat.\n\nBring a towel.',
      dateTime: daysFromNow(16, 23),
      duration: 120,
      tags: ['Special Event'],
      location: 'Pyre Sauna',
      image1: 'https://events.e2e.test/full-moon.png',
    },
  ];
}
