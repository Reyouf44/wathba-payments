// Runs a command against a throwaway PostgreSQL, so no Docker or local install is needed.
// Set DATABASE_URL yourself to use your own database instead.
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [command, ...args] = process.argv.slice(2);
const env = { WEBHOOK_SECRET: 'whsec_wathba_task', ...process.env };

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer().on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

let postgres;
if (!env.DATABASE_URL) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const port = await freePort();
  postgres = new EmbeddedPostgres({
    databaseDir: await mkdtemp(join(tmpdir(), 'payments-pg-')),
    port,
    user: 'postgres',
    password: 'postgres',
    persistent: false,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: () => {},
  });
  await postgres.initialise();
  await postgres.start();
  env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
}

const child = spawn(command, args, { stdio: 'inherit', env });
process.on('SIGINT', () => {}); // The child gets Ctrl+C too; wait for it, then clean up.
const code = await new Promise((resolve) => {
  child.on('exit', (exitCode) => resolve(exitCode ?? 1));
  child.on('error', (error) => { console.error(error); resolve(1); });
});
await postgres?.stop();
process.exit(code);
