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
  attachmentsRefusedMessage,
  startRequestForConnection,
  workerForAnotherComputer,
} from '@/lib/connections/connectedTask';
import {
  registerBrainConnection,
  resetBrainConnections,
} from '@/lib/connections/registry';
import { useSpaceHomeStore } from '@/lib/spaceHome';
import type { Space } from '@/store/spaceStore';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ACCOUNT_TOOLS = {
  mcpServers: { gateway: { headers: { Authorization: 'Bearer account' } } },
};

const request = {
  project_id: 'p1',
  space_id: 's1',
  question: 'write the report',
  model_platform: 'openai',
  model_type: 'gpt-5.2',
  api_key: 'cloud-key',
  installed_mcp: { mcpServers: { local: { command: 'npx' } } },
  env_path: '/Users/ana/.eigent/.env',
  browser_port: 9222,
  cdp_browsers: [{ port: 9222 }],
  device_account: 'ana',
  search_config: { source: 'device' },
  remote_sub_agent_config: { source: 'device' },
  new_agents: [
    {
      name: 'writer',
      mcp_tools: { mcpServers: { local: { command: 'npx' } } },
      custom_model_config: { model_credential: 'provider-7' },
    },
  ],
};

function office(sendAccount?: boolean) {
  registerBrainConnection({
    id: 'office',
    endpoint: 'https://office.example',
    getAccessToken: () => 'office-token',
    sendAccount,
  });
}

describe('a Task for a Brain on another computer', () => {
  beforeEach(() => resetBrainConnections());
  afterEach(() => resetBrainConnections());

  it('carries nothing that belongs to this computer or the account', () => {
    office();

    const sent = startRequestForConnection(request, 'office', ACCOUNT_TOOLS);

    expect(sent).toEqual({
      project_id: 'p1',
      space_id: 's1',
      question: 'write the report',
      model_platform: 'openai',
      model_type: 'gpt-5.2',
      api_key: 'cloud-key',
      installed_mcp: { mcpServers: {} },
      new_agents: [
        {
          name: 'writer',
          mcp_tools: { mcpServers: {} },
          custom_model_config: undefined,
        },
      ],
    });
    // The request of the app itself is left as it was.
    expect(request.env_path).toBe('/Users/ana/.eigent/.env');
  });

  it('carries the account connectors only where the account may go', () => {
    office(true);

    const sent = startRequestForConnection(request, 'office', ACCOUNT_TOOLS);

    expect(sent.installed_mcp).toEqual(ACCOUNT_TOOLS);
    expect(sent.new_agents[0].mcp_tools).toEqual(ACCOUNT_TOOLS);
  });

  it.each([
    ['a key saved here', { model_credential: 'provider-7' }],
    ['a sign-in saved here', { auth_source: 'codex' }],
    ['no model', { model_platform: '' }],
  ])('uses the model set up there for %s', (_, model) => {
    office();

    const sent = startRequestForConnection(
      { ...request, ...model },
      'office',
      null
    ) as Record<string, unknown>;

    expect(sent.use_brain_model).toBe(true);
    expect(sent.api_key).toBe('');
    expect(sent.model_type).toBe('');
    expect(sent.model_credential).toBeUndefined();
    expect(sent.auth_source).toBeUndefined();
  });

  it('adds a worker without the account and local tools', () => {
    expect(
      workerForAnotherComputer({
        name: 'writer',
        device_account: 'ana',
        mcp_tools: { mcpServers: { local: {} } },
        custom_model_config: { model_platform: 'openai', api_key: 'cloud' },
      })
    ).toEqual({
      name: 'writer',
      mcp_tools: { mcpServers: {} },
      custom_model_config: { model_platform: 'openai', api_key: 'cloud' },
    });
  });

  it('refuses attached files, whose paths are of this computer', () => {
    useSpaceHomeStore.setState({
      device: { id: 'desk_here', name: 'Studio iMac', platform: 'darwin' },
      brains: { brain_office: { connectionId: 'office', name: 'Office' } },
    });
    const at = (id: string) =>
      ({
        id: 's1',
        sourceType: 'blank',
        metadata: { homeDevice: { id, name: 'x' } },
      }) as unknown as Space;
    const t = ((key: string, values: { device: string }) =>
      `${key} ${values.device}`) as never;

    expect(attachmentsRefusedMessage(at('brain_office'), ['a.csv'], t)).toBe(
      'chat.attachments-stay-here Office'
    );
    expect(attachmentsRefusedMessage(at('brain_office'), [], t)).toBeNull();
    expect(attachmentsRefusedMessage(at('desk_here'), ['a.csv'], t)).toBeNull();
    useSpaceHomeStore.setState({ brains: {} });
  });
});
