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
  channelModelAccount,
  refreshChannelModelKey,
} from '@/lib/channelModel';
import { useAuthStore } from '@/store/authStore';
import { useEffect } from 'react';

const REFRESH_INTERVAL_MS = 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 30 * 1000;

/**
 * Keeps the cloud model that chats use supplied with the account's key, from
 * the moment the local backend is ready.
 */
export function useChannelModelKey(
  token: string | null,
  isBackendReady: boolean
) {
  const account = useAuthStore(channelModelAccount);

  useEffect(() => {
    if (!token || !isBackendReady) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const refresh = async () => {
      let next = REFRESH_INTERVAL_MS;
      try {
        await refreshChannelModelKey(account);
      } catch (error) {
        next = RETRY_INTERVAL_MS;
        console.warn('Could not refresh the model for chats:', error);
      }
      if (!stopped) timer = setTimeout(() => void refresh(), next);
    };
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [account, isBackendReady, token]);
}
