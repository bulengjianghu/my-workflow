import { spawnSync } from 'node:child_process';
import process from 'node:process';

const result = spawnSync(
  process.platform === 'win32' ? 'vitest.cmd' : 'vitest',
  ['run', '--config', 'tests/fixtures/coverage/vitest.config.ts', '--coverage'],
  { encoding: 'utf8', shell: false },
);

const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
if (result.status === 0 || !output.includes('Coverage')) {
  process.stderr.write(output);
  throw new Error('The below-threshold coverage fixture did not fail as expected.');
}

process.stdout.write('Coverage negative fixture rejected as expected.\n');
