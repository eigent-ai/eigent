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
  Inputbox,
  type FileAttachment,
} from '@/components/ChatBox/BottomBox/InputBox';
import { HostProvider } from '@/host';
import type { AppHost } from '@/host/types';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

type Draft = { value: string; files: FileAttachment[] };

const brief = { fileName: 'brief.pdf', filePath: '/u/brief.pdf' };
const lamp = { fileName: 'lamp.png', filePath: '/u/lamp.png' };

/** A composer owner like ChatBox or Workspace: it owns text and files. */
function renderComposer(initial: Draft, host?: AppHost) {
  const latest: { current: Draft } = { current: initial };
  let setDraft!: (update: (draft: Draft) => Draft) => void;

  function Owner() {
    const [draft, setState] = useState(initial);
    latest.current = draft;
    setDraft = (update) => setState(update);
    return (
      <Inputbox
        value={draft.value}
        onChange={(value) => setState((d) => ({ ...d, value }))}
        files={draft.files}
        onFilesChange={(files) => setState((d) => ({ ...d, files }))}
      />
    );
  }

  render(
    host ? (
      <HostProvider host={host}>
        <Owner />
      </HostProvider>
    ) : (
      <Owner />
    )
  );
  const editor = screen.getByRole('textbox');
  const update = (fn: (draft: Draft) => Draft) => act(() => setDraft(fn));
  return { editor, latest, update };
}

function chips(editor: HTMLElement) {
  return Array.from(editor.querySelectorAll<HTMLElement>('[data-rich-file]'));
}

describe('Inputbox inline file chips', () => {
  it('shows attached files inline, in the text, instead of a row above it', () => {
    const { editor } = renderComposer({
      value: 'Summarize [brief.pdf] using the style of [lamp.png] ',
      files: [brief, lamp],
    });

    const [pdf, image] = chips(editor);
    expect(pdf).toHaveAttribute('data-rich-file-kind', 'file');
    expect(pdf).toHaveAttribute('contenteditable', 'false');
    expect(pdf.textContent).toBe('[brief.pdf]');
    expect(image).toHaveAttribute('data-rich-file-kind', 'image');
    expect(image.textContent).toBe('[lamp.png]');
    expect(editor.textContent).toBe(
      'Summarize [brief.pdf] using the style of [lamp.png] '
    );
  });

  it('keeps bracketed text that names no attached file as text', () => {
    const { editor } = renderComposer({
      value: 'Check [ ] the box in [brief.pdf]',
      files: [],
    });
    expect(chips(editor)).toHaveLength(0);
  });

  it('adds a chip for a newly attached file at the end of the text', () => {
    const { editor, latest, update } = renderComposer({
      value: 'Compare these',
      files: [],
    });

    update((d) => ({ ...d, files: [brief] }));

    expect(latest.current.value).toBe('Compare these [brief.pdf] ');
    expect(chips(editor)).toHaveLength(1);
  });

  it('numbers a second file with the same name so each chip names one file', () => {
    const { latest, update } = renderComposer({
      value: '',
      files: [],
    });

    update((d) => ({ ...d, files: [lamp] }));
    update((d) => ({
      ...d,
      files: [
        ...d.files,
        { fileName: 'lamp.png', filePath: '/other/lamp.png' },
      ],
    }));

    expect(latest.current.files.map((f) => f.fileName)).toEqual([
      'lamp.png',
      'lamp (2).png',
    ]);
    expect(latest.current.value).toBe('[lamp.png] [lamp (2).png] ');
  });

  it('removes the file when its chip remove button is pressed', () => {
    const { editor, latest } = renderComposer({
      value: 'Use [brief.pdf] and [lamp.png] now',
      files: [brief, lamp],
    });

    const remove = chips(editor)[0].querySelector('[data-rich-file-remove]')!;
    expect(remove).toHaveAttribute('aria-label', 'Remove file: brief.pdf');
    fireEvent.mouseDown(remove);

    expect(latest.current.value).toBe('Use and [lamp.png] now');
    expect(latest.current.files).toEqual([lamp]);
    expect(chips(editor)).toHaveLength(1);
  });

  it('removes the file when Backspace deletes its chip', () => {
    const { editor, latest } = renderComposer({
      value: 'Use [brief.pdf]',
      files: [brief],
    });
    act(() => editor.focus());
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);

    fireEvent.keyDown(editor, { key: 'Backspace' });

    expect(latest.current.value).toBe('Use ');
    expect(latest.current.files).toEqual([]);
  });

  it('drops the chip when the owner detaches the file', () => {
    const { editor, latest, update } = renderComposer({
      value: 'Use [brief.pdf] and [lamp.png] now',
      files: [brief, lamp],
    });

    update((d) => ({ ...d, files: [lamp] }));

    expect(latest.current.value).toBe('Use and [lamp.png] now');
    expect(chips(editor)).toHaveLength(1);
  });

  it('never hides an attachment when the owner replaces the text', () => {
    const { latest, update } = renderComposer({
      value: 'Use [brief.pdf]',
      files: [brief],
    });

    // A cleared composer whose attachment is still pending stays visible.
    update((d) => ({ ...d, value: '' }));
    expect(latest.current.value).toBe('[brief.pdf] ');

    // Clearing both, as a finished send does, leaves an empty composer.
    update(() => ({ value: '', files: [] }));
    expect(latest.current.value).toBe('');
  });

  it('shows a folder icon and an image thumbnail reported by the desktop host', async () => {
    const getAttachmentPreview = vi.fn(async (filePath: string) =>
      filePath === '/u/refs'
        ? { success: true, kind: 'directory' }
        : { success: true, kind: 'file', thumbnail: 'data:image/png;base64,AA' }
    );
    const { editor } = renderComposer(
      {
        value: 'Look in [refs] for [shot.png]',
        files: [
          { fileName: 'refs', filePath: '/u/refs' },
          { fileName: 'shot.png', filePath: '/u/shot.png' },
        ],
      },
      { electronAPI: { getAttachmentPreview }, ipcRenderer: null }
    );

    await waitFor(() =>
      expect(editor.querySelector('[data-rich-file] img')).not.toBeNull()
    );
    const [folder, image] = chips(editor);
    expect(folder).toHaveAttribute('data-rich-file-kind', 'folder');
    expect(image.querySelector('img')).toHaveAttribute(
      'src',
      'data:image/png;base64,AA'
    );
    // The thumbnail replaces the name, but the text still holds the token.
    expect(image.textContent).toBe('[shot.png]');
    expect(getAttachmentPreview).toHaveBeenCalledTimes(2);
  });
});
