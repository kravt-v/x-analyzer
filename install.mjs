#!/usr/bin/env node
/**
 * Cross-platform Native Messaging installer for kravt_ · X-Analyzer.
 * Supports Windows (Chrome, Edge, Brave), macOS (Chrome, Brave, Edge), and Linux (Chrome, Chromium, Brave).
 * Usage:
 *   node install.mjs            # Install / re-register
 *   node install.mjs --uninstall
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST_NAME = 'com.bona.x_analyzer';
const NATIVE_DIR = path.join(__dirname, 'native-host');
const EXT_MANIFEST_PATH = path.join(__dirname, 'extension', 'manifest.json');
const UNINSTALL = process.argv.includes('--uninstall');

function deriveExtensionId() {
  const manifest = JSON.parse(fs.readFileSync(EXT_MANIFEST_PATH, 'utf8'));
  if (!manifest.key) throw new Error('extension/manifest.json is missing deterministic "key"');
  const der = Buffer.from(manifest.key, 'base64');
  const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16))).join('');
}

function buildManifestJson(wrapperPath, extensionId) {
  return JSON.stringify(
    {
      name: HOST_NAME,
      description: 'kravt_ X-Analyzer Local Bookmark Receiver (0% background CPU)',
      path: wrapperPath,
      type: 'stdio',
      allowed_origins: [`chrome-extension://${extensionId}/`],
    },
    null,
    2
  ) + '\n';
}

function installWindows(extensionId) {
  const wrapperPath = path.join(NATIVE_DIR, 'host.cmd');
  const manifestPath = path.join(NATIVE_DIR, `${HOST_NAME}.json`);
  const keys = [
    `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
    `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`,
    `HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\${HOST_NAME}`,
  ];

  if (UNINSTALL) {
    for (const key of keys) {
      spawnSync('reg.exe', ['delete', key, '/f'], { encoding: 'utf8' });
    }
    for (const f of [wrapperPath, manifestPath]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    console.log('Uninstalled Native Messaging host from Windows HKCU.');
    return;
  }

  fs.writeFileSync(wrapperPath, '@echo off\r\nnode "%~dp0host.mjs" %*\r\n', 'utf8');
  fs.writeFileSync(manifestPath, buildManifestJson(wrapperPath, extensionId), 'utf8');

  for (const key of keys) {
    const res = spawnSync('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'], {
      encoding: 'utf8',
    });
    if (res.status !== 0) {
      console.error(`Failed to register ${key}: ${res.stderr || res.stdout}`);
      process.exit(1);
    }
    console.log(`Registered: ${key}`);
  }
  console.log(`\nDone! Extension ID: ${extensionId}`);
  console.log(`Local queue file: ${path.join(__dirname, 'queue', 'bookmarks_live.json')}`);
}

function installPosix(extensionId) {
  const isMac = process.platform === 'darwin';
  const home = os.homedir();
  const wrapperPath = path.join(NATIVE_DIR, 'host.sh');
  const nodeBin = process.execPath;

  const targetDirs = isMac
    ? [
        path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts'),
        path.join(home, 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'),
        path.join(home, 'Library', 'Application Support', 'Microsoft Edge', 'NativeMessagingHosts'),
      ]
    : [
        path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts'),
        path.join(home, '.config', 'chromium', 'NativeMessagingHosts'),
        path.join(home, '.config', 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts'),
      ];

  if (UNINSTALL) {
    for (const dir of targetDirs) {
      const mf = path.join(dir, `${HOST_NAME}.json`);
      if (fs.existsSync(mf)) {
        fs.unlinkSync(mf);
        console.log(`Removed: ${mf}`);
      }
    }
    if (fs.existsSync(wrapperPath)) fs.unlinkSync(wrapperPath);
    console.log('Uninstalled Native Messaging host.');
    return;
  }

  fs.writeFileSync(wrapperPath, `#!/usr/bin/env bash\nexec "${nodeBin}" "$(dirname "$0")/host.mjs" "$@"\n`, 'utf8');
  fs.chmodSync(wrapperPath, 0o755);

  const manifestContent = buildManifestJson(wrapperPath, extensionId);
  let installed = 0;
  for (const dir of targetDirs) {
    const parent = path.dirname(dir);
    if (installed === 0 || fs.existsSync(parent)) {
      fs.mkdirSync(dir, { recursive: true });
      const mf = path.join(dir, `${HOST_NAME}.json`);
      fs.writeFileSync(mf, manifestContent, 'utf8');
      console.log(`Registered: ${mf}`);
      installed++;
    }
  }
  console.log(`\nDone! Extension ID: ${extensionId}`);
  console.log(`Local queue file: ${path.join(__dirname, 'queue', 'bookmarks_live.json')}`);
}

const extensionId = deriveExtensionId();
if (process.platform === 'win32') installWindows(extensionId);
else installPosix(extensionId);
