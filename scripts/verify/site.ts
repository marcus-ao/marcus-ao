import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { withServer } from './checks/server';
import { audit } from './checks/audit';

const rawArgs = process.argv.slice(2);
const cliArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
const { values } = parseArgs({ args: cliArgs, options: { url: { type: 'string' }, snapshot: { type: 'string' } } });

async function verify(origin: URL) {
  const snapshot = await audit(origin);
  if (values.snapshot) {
    await writeFile(values.snapshot, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  }
}

async function main() {
  if (values.url) await verify(new URL(values.url));
  else await withServer(verify);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
