const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
app.setPath('userData', process.env.PREVIEW_TEST_PROFILE);
// CI machines have no usable GPU. From Electron 45 the GPU process gives up
// several seconds after launch, and a screenshot taken at that moment fails
// with "Unable to capture screenshot". Software rendering from the start has
// no such moment, and this test checks layout and focus, not GPU output.
app.disableHardwareAcceleration();
const root = require('node:fs').realpathSync(process.env.PREVIEW_TEST_ASSETS);
async function readFile(filePath) {
  const resolved = await fs.realpath(filePath);
  if (!resolved.startsWith(root + path.sep)) throw new Error('Outside fixture');
  return fs.readFile(resolved);
}
app.whenReady().then(async () => {
  ipcMain.handle('preview-test-file', async (_event, channel, args) => {
    if (channel === 'open-file') return (await readFile(args[1])).toString();
    if (channel === 'get-file-preview-metadata')
      return { size: (await readFile(args[0])).length };
    if (channel === 'read-image')
      return (
        'data:image/svg+xml;base64,' +
        (await readFile(args[0])).toString('base64')
      );
    throw new Error('Unexpected fixture IPC: ' + channel);
  });
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Mirrors forwardPreviewGuestPresses (electron/main/previewGuestPointer.ts),
  // which the app installs on every attached preview guest.
  win.webContents.on('did-attach-webview', (_event, guest) => {
    guest.on('input-event', (_inputEvent, input) => {
      if (input.type !== 'mouseDown' && input.type !== 'touchStart') return;
      if (!win.webContents.isDestroyed())
        win.webContents.send('preview-guest-pointer-down', guest.id);
    });
  });
  await win.loadURL(process.env.PREVIEW_TEST_URL);
});
app.on('window-all-closed', () => app.quit());
