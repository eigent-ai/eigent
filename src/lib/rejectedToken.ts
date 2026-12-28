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
  getSessionWindowRole,
  postSessionWindowMessage,
} from '@/lib/sessionWindows';
import { getAuthStore } from '@/store/authStore';

let reportedToken: string | null = null;

/** Call when the server refused the saved access token a request carried. */
export function handleRejectedToken(token: string): void {
  if (getSessionWindowRole() === 'main') {
    getAuthStore().signOutRejectedToken(token);
    return;
  }
  // The main window owns the sign-in. Signing out only here would close this
  // window without a word while the main window still looks signed in.
  if (reportedToken === token) return;
  reportedToken = token;
  postSessionWindowMessage({ type: 'sign-in-rejected' });
}
