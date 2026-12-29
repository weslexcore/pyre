import { defineConfig } from '../../scripts/lib/config.ts';

export default defineConfig({
  name: 'fall-hours-menu',
  exports: [
    { size: 'reel', format: 'png' },
    {
      size: 'reel',
      format: 'png',
      transparent: true,
      filename: 'fall-hours-menu-reel-transparent',
    },
  ],
  settleMs: 150,
});
