import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      // the game, plus the live-campaign prototypes
      input: ['index.html', 'oneworld.html', 'twoclocks.html', 'timelens.html'],
    },
  },
});
