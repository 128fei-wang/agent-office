import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

function sessionToken(): string {
  const envToken = process.env.AGENT_OFFICE_SESSION_TOKEN || '';
  if (envToken) return envToken;
  try {
    const file = path.join(os.homedir(), '.agent-office', 'browser-session.token');
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

function injectSessionToken(): Plugin {
  return {
    name: 'agent-office-session-token',
    transformIndexHtml(html, ctx) {
      if (!ctx.server) return html;
      const token = sessionToken();
      if (!token) return html;
      return html.replace(
        '<head>',
        `<head>\n<script>window.AGENT_OFFICE_SESSION = ${JSON.stringify(token)};</script>`
      );
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), injectSessionToken()],
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true
  },
  preview: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true
  },
  build: {
    outDir: 'dist',
    sourcemap: true
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: false,
    include: ['src/**/*.test.{ts,tsx}']
  }
});
