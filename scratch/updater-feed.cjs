// Throwaway check for PR #2336: the installed Eigent, started by Playwright,
// goes through a real electron-updater update on Windows. Only GitHub's
// answers are stand-ins (version 9.9.9, the installer built in this job), given
// through the updater's own session. Clicks Update, then Launch new version,
// photographs the Windows notice, and ends when Eigent quits for the installer.
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const { _electron } = require(path.join(process.cwd(), 'node_modules', 'playwright-core'));
const [installer, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const appExe = path.join(process.env.LOCALAPPDATA, 'Programs', 'Eigent', 'Eigent.exe');
const t0 = Date.now(); const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
const log = (...a) => console.log(`${secs()}s`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const emit = async (page, name) => {
  const buf = await page.screenshot({ type: 'jpeg', quality: 60 }).catch(() => null);
  if (!buf) return;
  fs.writeFileSync(path.join(out, `${name}.jpg`), buf);
  const b64 = buf.toString('base64');
  console.log(`SHOT-BEGIN ${name}`);
  for (let i = 0; i < b64.length; i += 4000) console.log(`SHOT-DATA ${b64.slice(i, i + 4000)}`);
  console.log(`SHOT-END ${name}`);
};
setTimeout(() => { log('HARD STOP'); process.exit(2); }, 14 * 60 * 1000);

(async () => {
  const bytes = fs.readFileSync(installer);
  const sha512 = crypto.createHash('sha512').update(bytes).digest('base64');
  const size = bytes.length;
  log(`installer ${installer} ${size} bytes`);
  const fileUrl = 'file:///' + encodeURI(path.resolve(installer).replace(/\\/g, '/'));

  const app = await _electron.launch({
    executablePath: appExe,
    env: { ...process.env, EIGENT_UPDATE_CHECK_INTERVAL_MINUTES: '1' },
    timeout: 120000,
  });
  const proc = app.process();
  let exitedAt = null;
  proc.on('exit', (code) => { exitedAt = Date.now(); log(`Eigent exited with ${code}`); });
  log('launched, version', await app.evaluate(({ app }) => app.getVersion()));

  await app.evaluate(({ session, net }, a) => {
    globalThis.__asked = [];
    const v = '9.9.9';
    session.fromPartition('electron-updater', { cache: false }).protocol.handle('https', (req) => {
      const u = new URL(req.url); globalThis.__asked.push(`${u.host}${u.pathname}`);
      if (u.host !== 'github.com') return new Response('no', { status: 404 });
      if (u.pathname.endsWith('/releases.atom')) return new Response(`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>tag:github.com,2008:Repository/1/v${v}</id><updated>2027-01-02T00:00:00Z</updated><link rel="alternate" type="text/html" href="https://github.com/eigent-ai/eigent/releases/tag/v${v}"/><title>v${v}</title><content type="html">notes</content></entry></feed>`, { headers: { 'content-type': 'application/atom+xml' } });
      if (u.pathname.endsWith('/releases/latest')) return new Response(JSON.stringify({ tag_name: `v${v}` }), { headers: { 'content-type': 'application/json' } });
      if (/\/latest\.yml$/.test(u.pathname)) return new Response(`version: ${v}\nfiles:\n  - url: Eigent.Setup.${v}.exe\n    sha512: ${a.sha512}\n    size: ${a.size}\npath: Eigent.Setup.${v}.exe\nsha512: ${a.sha512}\nreleaseDate: '2027-01-02T00:00:00.000Z'\n`, { headers: { 'content-type': 'text/yaml' } });
      if (/\.exe$/.test(u.pathname)) return net.fetch(a.fileUrl);
      return new Response('no', { status: 404 });
    });
  }, { sha512, size, fileUrl });
  log('update feed stand-in installed');

  let page;
  for (let i = 0; i < 120 && !page; i++) {
    for (const w of app.windows()) { try { if (await w.evaluate(() => !!document.querySelector('#root') && typeof window.electronAPI === 'object')) page = w; } catch {} }
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('no app window');
  log('window', page.url().split('#')[1]);
  if (page.url().includes('#/login')) {
    await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('auth-storage') || '{"state":{},"version":13}');
      Object.assign(saved.state, { token: 'scratch-token', user_id: 1, email: 'scratch@example.invalid', username: 'scratch', initState: 'done', isFirstLaunch: false, onboardingCompleted: true });
      localStorage.setItem('auth-storage', JSON.stringify(saved)); location.reload();
    });
    await sleep(2000);
  }
  // Wait for the setup screen to go.
  for (let i = 0; i < 180; i++) { if (!(await page.locator('[role=progressbar]').count().catch(() => 0))) break; await sleep(1000); }
  log('setup screen gone, at', page.url().split('#')[1]);

  const update = page.locator('button[aria-label="Update"]');
  const launch = page.locator('button[aria-label="Launch new version"]');
  let clickedUpdate = false, lastPoke = 0;
  for (let i = 0; i < 600; i++) {
    if (await launch.count()) break;
    if (!clickedUpdate && (await update.count())) {
      log('Update button shown; clicking it'); await emit(page, 'feed-1-update-button');
      await update.first().click(); clickedUpdate = true;
    }
    if (!clickedUpdate && Date.now() - lastPoke > 20000) {
      lastPoke = Date.now();
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      if (i > 90) await page.evaluate(() => window.ipcRenderer?.invoke?.('check-update')).catch(() => {});
    }
    if (i % 20 === 0) {
      const bar = await page.locator('header, [data-top-bar], body').first().innerText().catch(() => '');
      log('waiting; top text:', bar.replace(/\s+/g, ' ').slice(0, 160));
    }
    await sleep(1000);
  }
  log('asked:', JSON.stringify([...new Set(await app.evaluate(() => globalThis.__asked))]));
  if (!(await launch.count())) { await emit(page, 'feed-no-launch-button'); throw new Error('no Launch new version button'); }
  await emit(page, 'feed-2-launch-button');
  const clickedAt = Date.now();
  log('clicking Launch new version');
  await launch.first().click();
  await sleep(900);
  const notice = await page.locator('[role=alertdialog]').innerText().catch((e) => `none (${e.message.slice(0, 80)})`);
  log('notice:', notice.replace(/\s+/g, ' '));
  await emit(page, 'feed-3-windows-notice');
  for (let i = 0; i < 60 && !exitedAt; i++) await sleep(500);
  log(exitedAt ? `Eigent closed ${((exitedAt - clickedAt) / 1000).toFixed(1)} s after the click` : 'Eigent did not close within 30 s');
  process.exit(0);
})().catch((e) => { log('FAIL', e.message.slice(0, 1500)); process.exit(1); });
