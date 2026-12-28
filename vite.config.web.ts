// ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
// ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
// Web-only Vite config for frontend-backend separation (no Electron).
// Usage: npm run dev:web | npm run build:web

import react from '@vitejs/plugin-react';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import { emojiData } from './scripts/vite-emoji-data';
import { katexWoff2Fonts } from './scripts/vite-katex-fonts';

const proxyHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
});
const proxyHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    resolve: {
      alias: {
        '@': path.join(__dirname, 'src'),
      },
    },
    plugins: [react(), emojiData(__dirname), katexWoff2Fonts()],
    optimizeDeps: {
      exclude: ['@stackframe/react'],
      force: true,
    },
    build: {
      outDir: 'dist-web',
      emptyOutDir: true,
      sourcemap: true,
    },
    server: {
      port: Number(process.env.PORT) || 5173,
      open: false,
      proxy: env.VITE_PROXY_URL
        ? {
            '/api': {
              target: env.VITE_PROXY_URL,
              changeOrigin: true,
              ws: true,
              agent: env.VITE_PROXY_URL.startsWith('https')
                ? proxyHttpsAgent
                : proxyHttpAgent,
            },
          }
        : undefined,
    },
  };
});
