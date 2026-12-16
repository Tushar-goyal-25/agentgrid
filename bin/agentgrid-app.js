#!/usr/bin/env node
// Opens the agentgrid app: its own window, every agent a real terminal in it.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The app made by `npm run make-app` has its own name, which macOS needs to allow
// notifications: open that one when it is there.
const made = path.join(os.homedir(), 'Applications', 'agentgrid.app');
if (process.platform === 'darwin' && fs.existsSync(made)) {
  spawn('open', [made], { detached: true, stdio: 'ignore' }).unref();
  console.log('agentgrid is opening in its own window.');
  process.exit(0);
}

const require = createRequire(import.meta.url);
const electron = require('electron'); // the path to the Electron binary
const main = fileURLToPath(new URL('../desktop/main.mjs', import.meta.url));
const child = spawn(electron, [main], { detached: true, stdio: 'ignore', env: { ...process.env, AGENTGRID_NODE: process.execPath } });
child.unref();
console.log('agentgrid is opening in its own window.');
