#!/usr/bin/env node
// Opens the agentgrid app: its own window, every agent a real terminal in it.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const electron = require('electron'); // the path to the Electron binary
const main = fileURLToPath(new URL('../desktop/main.mjs', import.meta.url));
const child = spawn(electron, [main], { detached: true, stdio: 'ignore', env: { ...process.env, AGENTGRID_NODE: process.execPath } });
child.unref();
console.log('agentgrid is opening in its own window.');
