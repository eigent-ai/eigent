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

import { isWeb } from '@/client/platform';
import { Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import App from './App';
import { ThemeProvider } from './components/Layout/ThemeProvider';
import { TooltipProvider } from './components/ui/tooltip';
import { ConnectionProvider } from './context/ConnectionContext';
import { createHost, HostProvider } from './host';
import './i18n';
import {
  followActiveSpaceConnection,
  loadHostBrainConnections,
} from './lib/connections';
import {
  getSessionWindowTarget,
  initSessionWindows,
} from './lib/sessionWindows';
import { applySessionWindowStoragePolicy } from './lib/sessionWindowStorage';
import { injectHost } from './store/chatStore';
import './style/index.css';
import './style/interfaceFonts.css';

// If you want use Node.js, the`nodeIntegration` needs to be enabled in the Main process.
// import './demos/node'
const host = createHost();
injectHost(host);
// Requests go to the Brain of the Space on screen: the one inside the app
// unless the Space names another connection.
followActiveSpaceConnection();
// Other Brains the user set up on this computer, if any.
void loadHostBrainConnections(host);
initSessionWindows(host);
const sessionWindowTarget = getSessionWindowTarget();
if (sessionWindowTarget) applySessionWindowStoragePolicy(sessionWindowTarget);
const Router = isWeb() ? BrowserRouter : HashRouter;
const initialChannel = isWeb() ? 'web' : 'desktop';

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <Suspense fallback={<div></div>}>
    <Router>
      <HostProvider host={host}>
        <ConnectionProvider channel={initialChannel}>
          <ThemeProvider>
            <TooltipProvider>
              <App />
            </TooltipProvider>
          </ThemeProvider>
        </ConnectionProvider>
      </HostProvider>
    </Router>
  </Suspense>
);

postMessage({ payload: 'removeLoading' }, '*');
