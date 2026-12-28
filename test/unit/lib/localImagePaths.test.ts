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

import {
  absoluteLocalPath,
  fileNameOfPath,
  inlineCodeFilePath,
  isImagePath,
} from '@/lib/localImagePaths';
import { describe, expect, it } from 'vitest';

describe('localImagePaths', () => {
  it('reads POSIX, Windows and file:// references as absolute local paths', () => {
    expect(absoluteLocalPath('/Users/lig/eigent/space_1/merged.png')).toBe(
      '/Users/lig/eigent/space_1/merged.png'
    );
    expect(absoluteLocalPath('C:\\Users\\dl\\out.png')).toBe(
      'C:\\Users\\dl\\out.png'
    );
    expect(absoluteLocalPath('D:/work/out.png')).toBe('D:/work/out.png');
    expect(absoluteLocalPath('file:///Users/me/a%20b.png')).toBe(
      '/Users/me/a b.png'
    );
    expect(absoluteLocalPath('file:///C:/Users/me/out.png')).toBe(
      'C:/Users/me/out.png'
    );
  });

  it('leaves web URLs, relative paths, network shares and templates alone', () => {
    for (const reference of [
      'https://example.com/a.png',
      'outputs/a.png',
      './a.png',
      '//server/share/a.png',
      '/tmp/${name}.png',
      '/a.png\n/b.png',
      '',
    ]) {
      expect(absoluteLocalPath(reference)).toBeNull();
    }
  });

  it('links only inline code that names a file', () => {
    expect(inlineCodeFilePath('/Users/me/out/merged_bench.png')).toBe(
      '/Users/me/out/merged_bench.png'
    );
    expect(inlineCodeFilePath('C:\\reports\\q3.pdf')).toBe(
      'C:\\reports\\q3.pdf'
    );
    // A folder, a command and a relative name stay plain code.
    expect(inlineCodeFilePath('/Users/me/out')).toBeNull();
    expect(inlineCodeFilePath('ls  -la /tmp/a.txt')).toBeNull();
    expect(inlineCodeFilePath('merged.png')).toBeNull();
  });

  it('names files and recognises images from either separator', () => {
    expect(fileNameOfPath('C:\\a\\b\\shot.PNG')).toBe('shot.PNG');
    expect(fileNameOfPath('/a/b/report.pdf')).toBe('report.pdf');
    expect(isImagePath('C:\\a\\b\\shot.PNG')).toBe(true);
    expect(isImagePath('/a/b/photo.webp')).toBe(true);
    expect(isImagePath('/a/b/report.pdf')).toBe(false);
  });
});
