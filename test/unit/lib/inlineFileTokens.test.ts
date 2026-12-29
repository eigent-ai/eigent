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

import {
  countFileTokens,
  fileToken,
  fileTokenLabel,
  insertFileTokens,
  isImageFileName,
  removeFileTokens,
  withUniqueFileLabels,
} from '@/lib/inlineFileTokens';
import { tokenizeRichPlainText } from '@/lib/richText';

describe('file tokens in rich text', () => {
  it('recognizes [name] only for attached files', () => {
    const text = 'Compare [lamp.png] with [draft] and [x]';
    expect(
      tokenizeRichPlainText(text, { fileLabels: new Set(['lamp.png']) })
    ).toEqual([
      { type: 'text', text: 'Compare ' },
      { type: 'file', text: '[lamp.png]' },
      { type: 'text', text: ' with [draft] and [x]' },
    ]);
    // Without attachments (the sent message bubble), brackets stay text.
    expect(tokenizeRichPlainText(text)).toEqual([{ type: 'text', text }]);
  });

  it('keeps #skill, @connector and URL tokens around file tokens', () => {
    expect(
      tokenizeRichPlainText('#pdf [a.pdf] @Gmail', {
        fileLabels: new Set(['a.pdf']),
      }).map((seg) => seg.type)
    ).toEqual(['skill', 'text', 'file', 'text', 'connector']);
    // A bracket inside a URL belongs to the URL.
    expect(
      tokenizeRichPlainText('https://x.dev/[a.pdf]', {
        fileLabels: new Set(['a.pdf']),
      }).some((seg) => seg.type === 'file')
    ).toBe(false);
  });

  it('makes a label that cannot end its token early', () => {
    expect(fileTokenLabel('shot [1].png')).toBe('shot (1).png');
    expect(fileTokenLabel('two\nlines.txt')).toBe('two lines.txt');
    expect(fileTokenLabel('   ')).toBe('file');
    expect(fileToken('shot [1].png')).toBe('[shot (1).png]');
  });

  it('tells images from other files by extension', () => {
    expect(isImageFileName('IMG_7116.JPG')).toBe(true);
    expect(isImageFileName('photo.heic')).toBe(true);
    expect(isImageFileName('brief.pdf')).toBe(false);
    expect(isImageFileName('references')).toBe(false);
    expect(isImageFileName('.png')).toBe(false);
  });
});

describe('insertFileTokens', () => {
  it('appends tokens space-separated and leaves the caret after them', () => {
    expect(insertFileTokens('like these', 10, ['a.png', 'b.png'])).toEqual({
      text: 'like these [a.png] [b.png] ',
      caret: 27,
    });
    expect(insertFileTokens('', 0, ['a.png'])).toEqual({
      text: '[a.png] ',
      caret: 8,
    });
  });

  it('inserts mid-sentence without doubling spaces', () => {
    expect(insertFileTokens('like  as it', 5, ['a.png'])).toEqual({
      text: 'like [a.png] as it',
      caret: 12,
    });
    expect(insertFileTokens('likeas', 4, ['a.png']).text).toBe(
      'like [a.png] as'
    );
  });

  it('clamps an offset past the end', () => {
    expect(insertFileTokens('hi', 99, ['a.png']).text).toBe('hi [a.png] ');
  });
});

describe('removeFileTokens', () => {
  const labels = new Set(['a.png']);

  it('removes the token and the space before it', () => {
    expect(removeFileTokens('like [a.png] as it', labels)).toBe('like as it');
    expect(removeFileTokens('like [a.png]', labels)).toBe('like');
    expect(removeFileTokens('[a.png] first', labels)).toBe('first');
    expect(removeFileTokens('[a.png] ', labels)).toBe('');
    expect(removeFileTokens('x [a.png] [a.png] y', labels)).toBe('x y');
  });

  it('leaves other files, line breaks and plain brackets alone', () => {
    expect(removeFileTokens('[b.png] then\n[a.png]', labels)).toBe(
      '[b.png] then\n'
    );
    expect(removeFileTokens('no tokens here', labels)).toBe('no tokens here');
  });
});

describe('countFileTokens', () => {
  it('counts each attached label', () => {
    const counts = countFileTokens(
      '[a.png] and [a.png] then [b.pdf] [c]',
      new Set(['a.png', 'b.pdf'])
    );
    expect(Object.fromEntries(counts)).toEqual({ 'a.png': 2, 'b.pdf': 1 });
  });
});

describe('withUniqueFileLabels', () => {
  it('numbers a newly attached file whose name is taken', () => {
    const existing = { fileName: 'pasted-image.png', filePath: '/t/1.png' };
    const next = withUniqueFileLabels(
      [
        existing,
        { fileName: 'pasted-image.png', filePath: '/t/2.png' },
        { fileName: 'pasted-image.png', filePath: '/t/3.png' },
        { fileName: 'notes', filePath: '/t/notes' },
      ],
      new Set(['/t/1.png'])
    );
    expect(next.map((file) => file.fileName)).toEqual([
      'pasted-image.png',
      'pasted-image (2).png',
      'pasted-image (3).png',
      'notes',
    ]);
    expect(next[0]).toBe(existing);
  });

  it('returns the same array when every label is free', () => {
    const files = [
      { fileName: 'a.png', filePath: '/a.png' },
      { fileName: 'b.png', filePath: '/b.png' },
    ];
    expect(withUniqueFileLabels(files, new Set())).toBe(files);
  });
});
