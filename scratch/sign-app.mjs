// Signs release/mac-arm64/Eigent.app the way electron-builder does (same
// signIgnore and entitlements), with the scratch certificate.
import { signAsync } from '@electron/osx-sign';
import fs from 'node:fs';
const cfg = JSON.parse(fs.readFileSync('electron-builder.json', 'utf8')).mac;
const ignore = cfg.signIgnore.map((r) => new RegExp(r));
const app = `${process.cwd()}/release/mac-arm64/Eigent.app`;
await signAsync({
  app,
  platform: 'darwin',
  identity: process.argv[2],
  identityValidation: false,
  preAutoEntitlements: false,
  ignore: (f) => ignore.some((r) => r.test(f)),
  optionsForFile: () => ({
    entitlements: cfg.entitlements,
    hardenedRuntime: true,
    timestamp: 'none',
  }),
});
console.log('signed');
