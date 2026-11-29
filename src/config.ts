// Configuration directory of the extension: the history file lives here, secrets live in the secret storage.
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Directory under the user configuration, honouring `XDG_CONFIG_HOME` when it is set. */
export function getConfigDir(): string {
  // An empty variable would make the path relative, so treat it as unset.
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  const dir = join(base, 'vscode-ai-balance');

  return dir;
}
