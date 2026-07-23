import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import process from 'node:process';
import { setTimeout } from 'node:timers';

const [mode, ...args] = process.argv.slice(2);

async function write(stream, value) {
  await new Promise((resolve, reject) => {
    stream.write(value, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function databaseConstructor(manifestPath) {
  const require = createRequire(manifestPath);
  return require('better-sqlite3');
}

if (mode === 'io') {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = Buffer.concat(chunks).toString('utf8');
  await Promise.all([
    write(process.stdout, `${input}:${'界'.repeat(120_000)}`),
    write(process.stderr, `diagnostic:${'错'.repeat(40_000)}`),
  ]);
} else if (mode === 'secret') {
  const secret = process.env.V0_SECRET_REFERENCE;
  process.stdout.write(
    `${JSON.stringify({
      present: typeof secret === 'string',
      digest:
        typeof secret === 'string'
          ? createHash('sha256').update(secret).digest('hex')
          : null,
    })}\n`,
  );
  await new Promise((resolve) => setTimeout(resolve, 1_000));
} else if (mode === 'sqlite-basic') {
  const [manifestPath, databasePath] = args;
  const Database = databaseConstructor(manifestPath);
  const database = new Database(databasePath);
  database.exec('CREATE TABLE facts (value TEXT NOT NULL)');
  let rollbackObserved = false;
  try {
    database.transaction(() => {
      database.prepare('INSERT INTO facts (value) VALUES (?)').run('rolled-back');
      throw new Error('rollback');
    })();
  } catch {
    rollbackObserved =
      database.prepare('SELECT count(*) AS count FROM facts').get().count === 0;
  }
  database.transaction(() => {
    database.prepare('INSERT INTO facts (value) VALUES (?)').run('committed');
  })();
  const integrity = database.pragma('integrity_check', { simple: true });
  const count = database.prepare('SELECT count(*) AS count FROM facts').get().count;
  const sqliteVersion = database.prepare('SELECT sqlite_version() AS version').get().version;
  database.close();
  process.stdout.write(
    `${JSON.stringify({ count, integrity, rollbackObserved, sqliteVersion })}\n`,
  );
} else if (mode === 'sqlite-busy') {
  const [manifestPath, databasePath] = args;
  const Database = databaseConstructor(manifestPath);
  const first = new Database(databasePath);
  const second = new Database(databasePath);
  first.exec('CREATE TABLE facts (value TEXT NOT NULL)');
  second.pragma('busy_timeout = 50');
  first.exec('BEGIN IMMEDIATE');
  first.prepare('INSERT INTO facts (value) VALUES (?)').run('held');
  let busyCode = null;
  try {
    second.prepare('INSERT INTO facts (value) VALUES (?)').run('blocked');
  } catch (error) {
    busyCode = error.code;
  }
  first.exec('ROLLBACK');
  second.prepare('INSERT INTO facts (value) VALUES (?)').run('after-release');
  const count = second.prepare('SELECT count(*) AS count FROM facts').get().count;
  first.close();
  second.close();
  process.stdout.write(`${JSON.stringify({ busyCode, count })}\n`);
} else if (mode === 'sqlite-write-and-die') {
  const [manifestPath, databasePath] = args;
  const Database = databaseConstructor(manifestPath);
  const database = new Database(databasePath);
  database.pragma('journal_mode = WAL');
  database.exec('CREATE TABLE facts (value TEXT NOT NULL)');
  database.prepare('INSERT INTO facts (value) VALUES (?)').run('durable');
  database.pragma('wal_checkpoint(FULL)');
  process.kill(process.pid, 'SIGKILL');
} else if (mode === 'sqlite-inspect') {
  const [manifestPath, databasePath] = args;
  const Database = databaseConstructor(manifestPath);
  const database = new Database(databasePath);
  const integrity = database.pragma('integrity_check', { simple: true });
  const count = database.prepare('SELECT count(*) AS count FROM facts').get().count;
  database.close();
  process.stdout.write(`${JSON.stringify({ count, integrity })}\n`);
} else if (mode === 'sqlite-probe') {
  const [manifestPath] = args;
  const Database = databaseConstructor(manifestPath);
  const database = new Database(':memory:');
  const sqliteVersion = database.prepare('SELECT sqlite_version() AS version').get().version;
  database.close();
  process.stdout.write(
    `${JSON.stringify({
      electron: process.versions.electron ?? null,
      sqliteVersion,
    })}\n`,
  );
} else {
  process.stderr.write(`Unknown runtime-child mode: ${String(mode)}\n`);
  process.exitCode = 2;
}
