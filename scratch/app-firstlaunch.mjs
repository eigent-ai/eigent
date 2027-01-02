// Throwaway check for PR #2336. Attaches to the Eigent window the installer
// started (its own CDP port), lets it past sign-in with a made-up local
// session, and records the setup screen each second until the app is ready.
// Prints one screenshot per step into the log.
import fs from 'node:fs'; import path from 'node:path';
const [out, label = 'app'] = process.argv.slice(2); fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now(); const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
let page;
for (let i = 0; i < 360 && !page; i++) {
  await sleep(250);
  for (let p = 9222; p < 9232 && !page; p++) {
    const list = await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(300) }).then((r) => r.json()).catch(() => []);
    page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
  }
}
if (!page) { console.log('no app window found'); process.exit(1); }
console.log(`${secs()}s window found`);
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const wait = new Map(); let blocked = 0;
const cdp = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  // With OFFLINE=1 the cloud account server can't be reached, so a made-up
  // session is not turned away before the setup screen shows.
  if (d.method === 'Fetch.requestPaused') { blocked++; cdp('Fetch.failRequest', { requestId: d.params.requestId, errorReason: 'ConnectionRefused' }); return; }
  wait.get(d.id)?.(d.result ?? d.error);
};
if (process.env.OFFLINE === '1') { await cdp('Fetch.enable', { patterns: [{ urlPattern: '*eigent.ai*' }, { urlPattern: '*stack-auth*' }] }); console.log('cloud requests blocked'); }
const evaluate = async (fn) => (await cdp('Runtime.evaluate', { expression: `(${fn})()`, returnByValue: true, awaitPromise: true })).result?.value;
const emit = async (name) => {
  const shot = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
  if (!shot?.data) return;
  fs.writeFileSync(path.join(out, `${name}.jpg`), Buffer.from(shot.data, 'base64'));
  console.log(`SHOT-BEGIN ${name}`);
  for (let i = 0; i < shot.data.length; i += 4000) console.log(`SHOT-DATA ${shot.data.slice(i, i + 4000)}`);
  console.log(`SHOT-END ${name}`);
};
await sleep(1500);
console.log('signing in:', await evaluate(() => {
  const raw = localStorage.getItem('auth-storage');
  const saved = raw ? JSON.parse(raw) : { state: {}, version: 13 };
  const had = raw ? `kept (email ${saved.state?.email ?? '-'}, token ${saved.state?.token ? 'set' : 'none'})` : 'new';
  Object.assign(saved.state, { token: 'scratch-token', user_id: 1, email: 'scratch@example.invalid', username: 'scratch', initState: 'done', isFirstLaunch: false, onboardingCompleted: true });
  localStorage.setItem('auth-storage', JSON.stringify(saved));
  setTimeout(() => location.reload(), 0);
  return had;
}));
await sleep(1500);
const read = () => {
  const bar = document.querySelector('[role=progressbar]');
  if (!bar) return null;
  const box = bar.parentElement;
  return { value: bar.getAttribute('aria-valuenow'), label: bar.getAttribute('aria-label'), sheen: !!document.querySelector('[data-testid=progress-install-sheen]'), text: box.innerText.replace(/\s+/g, ' ').slice(0, 300) };
};
let seen = false, gone = 0, lastTitle = '', n = 0, lastValue = -1, backwards = 0;
while (Date.now() - t0 < 240_000) {
  const s = await evaluate(read);
  console.log(`${secs()}s ${s ? `${Number(s.value).toFixed(1)}% sheen=${s.sheen} label=${s.label} | ${s.text}` : 'no setup screen'}`);
  if (s) {
    seen = true; gone = 0;
    const v = Number(s.value); if (v + 0.01 < lastValue) { backwards++; console.log(`  bar went back from ${lastValue.toFixed(1)} to ${v.toFixed(1)}`); } lastValue = v;
    const title = s.text.replace(/\d[\d,.]*/g, '#').split('#')[0];
    if (title !== lastTitle) { lastTitle = title; await emit(`${label}-setup-${++n}-${secs()}s`); }
  } else if (seen && ++gone >= 4) break;
  await sleep(1000);
}
console.log(`bar went backwards ${backwards} times; ${blocked} cloud requests blocked`);
await emit(`${label}-after-setup`);
console.log('window text at the end:', (await evaluate(() => document.body.innerText.slice(0, 300)))?.replace(/\s+/g, ' '));
process.exit(0);
