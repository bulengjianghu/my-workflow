import { spawnSync } from 'node:child_process';
import process from 'node:process';

const result = spawnSync(
  process.platform === 'win32' ? 'dependency-cruiser.cmd' : 'dependency-cruiser',
  [
    '--config',
    'dependency-cruiser.config.mjs',
    'tests/fixtures/boundaries/reverse-import',
  ],
  { encoding: 'utf8', shell: false },
);

const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
if (result.status === 0 || !output.includes('contracts-cannot-depend-upward')) {
  process.stderr.write(output);
  throw new Error('The reverse-dependency fixture was not rejected by the expected rule.');
}

process.stdout.write('Boundary negative fixture rejected as expected.\n');
