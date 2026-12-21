// A test-owned stand-in for the backend: it ignores SIGTERM and starts one
// worker, either in its own process group (`group`) or in a new session
// (`session`), the way TerminalToolkit and workspace workers start commands.
// Both processes expire by themselves even if the test's cleanup fails.
const { spawn } = require('node:child_process');

const worker = spawn(
  process.execPath,
  ['-e', 'setTimeout(() => process.exit(0), 10000); process.send("ready");'],
  {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {},
    detached: process.argv[2] === 'session',
  }
);

process.on('SIGTERM', () => {});
worker.once('message', () => process.send({ workerPid: worker.pid }));
setTimeout(() => {
  worker.kill('SIGKILL');
  process.exit(0);
}, 10000).unref();
