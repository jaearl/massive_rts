import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      // the game, plus the live campaign and its prototypes
      input: ['index.html', 'campaign.html', 'oneworld.html', 'twoclocks.html', 'timelens.html'],
    },
  },
});
