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

import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

const fields = [
  {
    name: 'Input',
    renderField: (note: string) => render(<Input note={note} />),
  },
  {
    name: 'Textarea',
    renderField: (note: string) =>
      render(<Textarea variant="enhanced" note={note} />),
  },
];

describe.each(fields)('$name note', ({ renderField }) => {
  it('shows the note as written', () => {
    const note = 'Use <b>name</b> & <img src="logo.png"> &amp; more';
    const { container } = renderField(note);

    expect(screen.getByText(note)).toBeInTheDocument();
    expect(container.querySelector('b, img')).toBeNull();
  });

  it('links web addresses and keeps the text around them', () => {
    const note =
      'Get it from: https://example.com/keys?a=1&b=2 or http://example.org (optional)';
    const { container } = renderField(note);

    const links = screen.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://example.com/keys?a=1&b=2',
      'http://example.org',
    ]);
    for (const link of links) {
      expect(link.textContent).toBe(link.getAttribute('href'));
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      expect(link).toHaveClass(
        'underline',
        'text-ds-text-status-splitting-strong-default',
        'hover:opacity-70',
        'cursor-pointer',
        'transition-opacity',
        'duration-200'
      );
    }
    expect(container.textContent).toBe(note);
  });

  it('keeps every character of an address in the link', () => {
    const url = 'https://example.com/"title="x"<i>y</i>';
    const { container } = renderField(url);

    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', url);
    expect(link.textContent).toBe(url);
    expect(link).not.toHaveAttribute('title');
    expect(container.querySelector('i')).toBeNull();
  });

  it('links only http and https addresses', () => {
    renderField('mailto:help@example.com ftp://example.com');

    expect(screen.queryByRole('link')).toBeNull();
  });
});
