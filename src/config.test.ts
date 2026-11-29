import * as assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { getConfigDir } from './config';

// The directory is resolved on every call, so the temporary root only has to exist before the first one.
const tmp = mkdtempSync(join(tmpdir(), 'ai-balance-config-'));

process.env.XDG_CONFIG_HOME = tmp;

test('the config directory honours XDG_CONFIG_HOME', () => {
  assert.equal(getConfigDir(), join(tmp, 'vscode-ai-balance'));
});

test('an empty XDG_CONFIG_HOME falls back to the home directory', () => {
  const saved = process.env.XDG_CONFIG_HOME;

  process.env.XDG_CONFIG_HOME = '';

  const dir = getConfigDir();

  process.env.XDG_CONFIG_HOME = saved;

  assert.equal(dir, join(homedir(), '.config', 'vscode-ai-balance'));
});
