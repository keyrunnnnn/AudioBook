import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Local dev with the Cloudflare Pages Function: run
      // `npx wrangler pages dev` (port 8788) alongside `npm run dev`.
      // Firebase alternative: point this at http://127.0.0.1:5001 instead.
      '/api': 'http://127.0.0.1:8788',
    },
  },
});
