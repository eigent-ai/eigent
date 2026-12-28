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

import { describe, expect, it } from 'vitest';

import { renderAuthCallbackPage } from '../../../../electron/main/authCallbackPage';

function render(status: 'success' | 'error') {
  const html = renderAuthCallbackPage({
    status,
    title: "You're signed in",
    message: 'You can close this tab and go back to Eigent.',
  });
  return { html, doc: new DOMParser().parseFromString(html, 'text/html') };
}

describe('renderAuthCallbackPage', () => {
  it('shows the Eigent logo with the title and message', () => {
    const { doc } = render('success');

    expect(doc.title).toBe("You're signed in | Eigent");
    expect(doc.querySelector('[aria-label="Eigent"] svg path')).not.toBeNull();
    expect(doc.querySelector('h1')?.textContent).toBe("You're signed in");
    expect(doc.querySelector('main p')?.textContent).toBe(
      'You can close this tab and go back to Eigent.'
    );
  });

  it('gives success and error their own icon', () => {
    const icon = (status: 'success' | 'error') =>
      render(status).doc.querySelector('.icon')?.innerHTML;

    expect(icon('success')).not.toBe(icon('error'));
  });

  it('loads nothing the callback server cannot serve', () => {
    const { doc } = render('success');

    expect(
      doc.querySelectorAll('link, script, img, iframe, [src], [href]')
    ).toHaveLength(0);
  });
});
