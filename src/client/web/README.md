# Web client

Web-specific components. Used when `host.electronAPI` is null (from `useHost()`).

- No Electron API
- Brain endpoint from VITE_BRAIN_ENDPOINT or user config
- Access token of a standalone Brain from VITE_BRAIN_ACCESS_TOKEN (see
  [Network access](../../../backend/README.md#network-access))
- File upload UI (no local file picker)
