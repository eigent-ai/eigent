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

import metaImage from '@/assets/model/meta.svg';
import nodecodeImage from '@/assets/model/nodecode.svg';
import { INIT_PROVODERS } from '@/lib/llm';
import { getModelImage } from '@/shared/modelProviderImages';

describe('INIT_PROVODERS', () => {
  it('includes Meta Model API with Muse Spark model discovery', () => {
    const provider = INIT_PROVODERS.find((item) => item.id === 'meta');

    expect(provider).toMatchObject({
      name: 'Meta',
      apiHost: 'https://api.meta.ai/v1',
      model_type: '',
      modelsEndpoint: '/models',
      modelIdPrefix: 'muse-spark-',
      websiteUrl: 'https://dev.meta.ai/docs/quickstart',
    });
    expect(getModelImage('meta')).toBe(metaImage);
  });

  it('includes Nebius Token Factory as an OpenAI-compatible BYOK provider', () => {
    const provider = INIT_PROVODERS.find((item) => item.id === 'nebius');

    expect(provider).toMatchObject({
      name: 'Nebius Token Factory',
      apiHost: 'https://api.tokenfactory.nebius.com/v1',
      modelsEndpoint: '/models',
      websiteUrl: 'https://docs.tokenfactory.nebius.com/quickstart',
    });
  });

  it('includes Nodecode as an OpenAI-compatible BYOK provider', () => {
    const provider = INIT_PROVODERS.find((item) => item.id === 'nodecode');

    expect(provider).toMatchObject({
      name: 'Nodecode',
      apiHost: 'https://api.nodecode.ai/v1',
      model_type: '',
      modelsEndpoint: '/models',
      websiteUrl: 'https://nodecode.ai/zero-data-retention',
    });
    expect(getModelImage('nodecode')).toBe(nodecodeImage);
  });
});
