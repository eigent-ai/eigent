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

import eigentLogo from '../../src/assets/logo/eigent.svg?raw';

export type AuthCallbackPageOptions = {
  status: 'success' | 'error';
  /** Static copy only: title and message are inserted as HTML. */
  title: string;
  message: string;
};

const STATUS_ICONS = {
  success: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  error: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>',
};

// One blurred agent card of the eigent.ai sign-in background.
function backgroundCard(
  x: number,
  y: number,
  scale: number,
  accent: 'pink' | 'blue'
): string {
  return `<g transform="translate(${x} ${y}) scale(${scale})">
      <rect class="card" width="560" height="130" rx="28"/>
      <rect class="${accent}" x="34" y="36" width="250" height="24" rx="12"/>
      <rect class="line" x="34" y="84" width="420" height="16" rx="8"/>
    </g>`;
}

/**
 * The page the user's browser shows after a sign-in returns to a local
 * callback server. It matches the eigent.ai sign-in page and is
 * self-contained, because the callback server serves nothing else.
 */
export function renderAuthCallbackPage({
  status,
  title,
  message,
}: AuthCallbackPageOptions): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} | Eigent</title>
  <style>
    :root {
      color-scheme: light dark;
      --canvas: #f5f5f5;
      --card: #ffffff;
      --ink: #222222;
      --line: #eeeeee;
      --pink: #f4c2cf;
      --blue: #8cc8dc;
      --success: #00803a;
      --error: #d4000a;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --canvas: #121212;
        --ink: #f5f5f5;
        --success: #6fd58d;
        --error: #ff9c8f;
      }
      .background { display: none; }
      .logo { filter: invert(1); }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 96px 24px;
      background: var(--canvas);
      color: var(--ink);
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      text-align: center;
    }
    .background { position: fixed; inset: 0; z-index: -1; width: 100%; height: 100%; opacity: 0.3; }
    .card { fill: var(--card); }
    .line { fill: var(--line); }
    .pink { fill: var(--pink); }
    .blue { fill: var(--blue); }
    .logo { position: absolute; top: 24px; left: 50%; transform: translateX(-50%); }
    .logo svg { display: block; width: auto; height: 40px; }
    main { max-width: 384px; }
    .icon { width: 40px; height: 40px; color: var(--${status}); }
    h1 { margin: 24px 0 12px; font-size: 30px; line-height: 1.2; }
    p { margin: 0; font-size: 14px; line-height: 1.5; }
  </style>
</head>
<body>
  <svg class="background" viewBox="0 0 1920 1200" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <filter id="blur"><feGaussianBlur stdDeviation="5"/></filter>
    <g filter="url(#blur)">
    ${backgroundCard(855, 110, 0.97, 'pink')}
    ${backgroundCard(472, 252, 1.06, 'pink')}
    ${backgroundCard(802, 398, 1.42, 'pink')}
    ${backgroundCard(115, 590, 1.75, 'blue')}
    ${backgroundCard(604, 833, 2.13, 'blue')}
    </g>
  </svg>
  <div class="logo" role="img" aria-label="Eigent">${eigentLogo}</div>
  <main>
    <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${STATUS_ICONS[status]}</svg>
    <h1>${title}</h1>
    <p>${message}</p>
  </main>
</body>
</html>`;
}
