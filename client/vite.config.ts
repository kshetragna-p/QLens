import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig(({ mode }) => {
  // Read only the server address. The database passwords in .env must never reach the browser.
  const env = loadEnv(mode, projectRoot, 'SERVER_');
  const target = `http://${env.SERVER_HOST ?? '127.0.0.1'}:${env.SERVER_PORT ?? '4000'}`;

  return {
    plugins: [react(), tailwindcss()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      // The browser sees one origin, so the API needs no CORS headers.
      proxy: { '/api': { target } },
    },
    test: { environment: 'node', include: ['tests/**/*.test.ts'] },
  };
});
