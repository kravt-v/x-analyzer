#!/usr/bin/env node
/**
 * Registers the Chrome & Edge Native Messaging host manifest in HKCU (no admin required).
 */

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(__dirname, 'com.bona.x_analyzer.json');

const keys = [
  'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.bona.x_analyzer',
  'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.bona.x_analyzer',
];

for (const key of keys) {
  const res = spawnSync('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    console.error(`Failed to register ${key}: ${res.stderr || res.stdout}`);
    process.exit(1);
  }
  console.log(`Registered: ${key} -> ${manifestPath}`);
}
