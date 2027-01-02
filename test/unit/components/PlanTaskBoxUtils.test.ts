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

import { parseStreamingTasks } from '@/components/ChatBox/TaskBox/PlanTaskBox/utils';
import { decodePlannerText } from '@/lib/projector/chat/presentation';

describe('parseStreamingTasks', () => {
  it('parses completed and streaming task tags', () => {
    expect(parseStreamingTasks('<task>First task</task><task>Second')).toEqual({
      tasks: ['First task', 'Second'],
      isStreaming: true,
    });
  });

  it('leaves out what the planner writes around the task tags', () => {
    expect(parseStreamingTasks('Thinking through the subtasks')).toEqual({
      tasks: [],
      isStreaming: false,
    });
    expect(
      parseStreamingTasks('Two workers fit.\n\n<tasks>\n<task>First task')
    ).toEqual({ tasks: ['First task'], isStreaming: true });
  });

  it('does not show a closing tag that is still arriving', () => {
    expect(parseStreamingTasks('<task>First task</ta')).toEqual({
      tasks: ['First task'],
      isStreaming: true,
    });
  });
  it('shows the & sign, not the XML escape the planner wrote', () => {
    expect(
      parseStreamingTasks(
        '<task>run `cmd /d /c "echo SHELL_OK &amp; dir /b"`</task><task>a &lt;b&gt; &amp; c'
      )
    ).toEqual({
      tasks: ['run `cmd /d /c "echo SHELL_OK & dir /b"`', 'a <b> & c'],
      isStreaming: true,
    });
  });
  it('never shows the escape while a subtask streams in', () => {
    const stream =
      '<tasks><task>run `cmd /d /c "echo SHELL_OK &amp; dir /b"`</task></tasks>';
    for (let end = 1; end <= stream.length; end += 1) {
      const { tasks } = parseStreamingTasks(stream.slice(0, end));
      expect(tasks.join('\n')).not.toContain('&amp;');
    }
  });
});

describe('decodePlannerText', () => {
  it.each([
    ['echo a &amp; echo b', 'echo a & echo b'],
    ['&lt;div class=&quot;x&quot;&gt;', '<div class="x">'],
    ['it&apos;s, it&#39;s, it&#x27;s', "it's, it's, it's"],
    ['replace &amp;amp; with &amp;', 'replace &amp; with &'],
    ['AT&T and R&D', 'AT&T and R&D'],
    ["curl 'https://x.test/?a=1&copy=2'", "curl 'https://x.test/?a=1&copy=2'"],
    ['&nbsp;&copy;&amp', '&nbsp;&copy;&amp'],
    ['&#0; &#xD800; &#x110000;', '&#0; &#xD800; &#x110000;'],
    // Written as plain text (a bare & or <): the escapes are meant as written.
    [
      'Replace every & in index.html with &amp;',
      'Replace every & in index.html with &amp;',
    ],
    ['Escape < as &lt; in the template', 'Escape < as &lt; in the template'],
    ['R&D &amp; ops', 'R&D &amp; ops'],
    ['if a > b &amp;&amp; c', 'if a > b && c'],
  ])('decodes %j', (text, expected) => {
    expect(decodePlannerText(text)).toBe(expected);
  });

  it('ignores an escape or a tag still arriving at the end', () => {
    expect(decodePlannerText('a &amp; b &am', { arriving: true })).toBe(
      'a & b &am'
    );
    expect(decodePlannerText('a &amp; b</ta', { arriving: true })).toBe(
      'a & b</ta'
    );
    expect(decodePlannerText('a &amp; b &am')).toBe('a &amp; b &am');
  });
});
