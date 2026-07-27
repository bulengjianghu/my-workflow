import { execFile } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

function segment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, '_');
}

async function git(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv) {
  return await execute('git', [...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GIT_TERMINAL_PROMPT: '0',
      ...env,
    },
  });
}

function sanitizeBody(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  const result = body.split(/\r?\n/u)
    .filter((line) => !/^My-Workflow-(?:Run|Activation|Effect):/iu.test(line.trim()))
    .join('\n')
    .trim();
  return result.length === 0 ? undefined : result;
}

function validateSubject(subject: string): void {
  if (
    /[\r\n]/u.test(subject)
    || /^My-Workflow-(?:Run|Activation|Effect):/iu.test(subject.trim())
  ) {
    throw new Error('commit subject cannot contain protected metadata');
  }
}

interface ParsedChange {
  readonly kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'mode_changed' | 'untracked';
  readonly path: string;
  readonly oldPath?: string;
}

function parseDiffChanges(output: string): ParsedChange[] {
  const tokens = output.split('\0').filter((token) => token.length > 0);
  const changes: ParsedChange[] = [];
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index++];
    if (status === undefined) break;
    if (/^[RC]/u.test(status)) {
      const oldPath = tokens[index++];
      const path = tokens[index++];
      if (oldPath === undefined || path === undefined) {
        throw new Error('Git returned an incomplete rename/copy record');
      }
      changes.push({ kind: 'renamed', oldPath, path });
    } else {
      const path = tokens[index++];
      if (path === undefined) throw new Error('Git returned an incomplete change record');
      changes.push({
        kind: status.startsWith('A')
          ? 'added'
          : status.startsWith('D')
            ? 'deleted'
            : status === 'T'
              ? 'mode_changed'
              : 'modified',
        path,
      });
    }
  }
  return changes;
}

function changePaths(changes: readonly ParsedChange[]): string[] {
  return changes.flatMap(({ path, oldPath }) =>
    oldPath === undefined ? [path] : [oldPath, path]);
}

function globMatches(pattern: string, path: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/gu, '\\$&');
  const expression = escaped
    .replace(/\*\*/gu, '__MY_WORKFLOW_DOUBLE_STAR__')
    .replace(/\*/gu, '[^/]*')
    .replace(/__MY_WORKFLOW_DOUBLE_STAR__/gu, '.*');
  return new RegExp(`^${expression}$`, 'u').test(path);
}

function assertFullCommit(commit: string): void {
  if (!/^[0-9a-f]{40}$/u.test(commit)) {
    throw new Error('commit must be a full 40-character SHA');
  }
}

export class GitWorkspaceAdapter {
  #worktreeRealpath: string | undefined;

  constructor(readonly options: {
    readonly repository: string;
    readonly managedRoot: string;
    readonly worktreeRealpath?: string;
  }) {
    this.#worktreeRealpath = options.worktreeRealpath;
  }

  async createRunWorkspace(input: {
    readonly effectId: string;
    readonly runId: string;
    readonly branch: string;
    readonly baselineCommit: string;
  }): Promise<{
    readonly branch: string;
    readonly worktreeRealpath: string;
    readonly baselineCommit: string;
  }> {
    assertFullCommit(input.baselineCommit);
    await mkdir(this.options.managedRoot, { recursive: true });
    const worktreeRealpath = join(
      this.options.managedRoot,
      `${segment(input.runId)}-${segment(input.effectId)}`,
    );
    try {
      await git(this.options.repository, [
        'show-ref',
        '--verify',
        '--quiet',
        `refs/heads/${input.branch}`,
      ]);
      const worktrees = (await git(this.options.repository, [
        'worktree',
        'list',
        '--porcelain',
      ])).stdout.split(/\n\n+/u);
      const expectedBranch = `branch refs/heads/${input.branch}`;
      const matching = worktrees.find((block) =>
        block.split('\n').includes(`worktree ${worktreeRealpath}`)
        && block.split('\n').includes(expectedBranch));
      if (matching !== undefined) {
        const current = (await git(worktreeRealpath, ['rev-parse', 'HEAD'])).stdout.trim();
        if (current !== input.baselineCommit) {
          throw new Error('recovered run workspace baseline conflict');
        }
        this.#worktreeRealpath = worktreeRealpath;
        return {
          branch: input.branch,
          worktreeRealpath,
          baselineCommit: input.baselineCommit,
        };
      }
      throw new Error('run branch conflict');
    } catch (error) {
      if ((error as Error).message === 'run branch conflict') throw error;
      if ((error as { readonly code?: string | number }).code !== 1) throw error;
    }
    try {
      await access(worktreeRealpath);
      throw new Error('run worktree path conflict');
    } catch (error) {
      if ((error as Error).message === 'run worktree path conflict') throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await git(this.options.repository, [
      'worktree',
      'add',
      '-b',
      input.branch,
      worktreeRealpath,
      input.baselineCommit,
    ]);
    this.#worktreeRealpath = worktreeRealpath;
    return { branch: input.branch, worktreeRealpath, baselineCommit: input.baselineCommit };
  }

  async createBoundary(input: {
    readonly kind: 'checkpoint' | 'collaboration_delivery' | 'delivery';
    readonly expectedParent: string;
    readonly writeScope: readonly string[];
    readonly expectedPaths: readonly string[];
    readonly subject: string;
    readonly body?: string;
    readonly ownership: {
      readonly runId: string;
      readonly activationId: string;
      readonly effectId: string;
    };
  }): Promise<{ readonly changed: boolean; readonly commit: string }> {
    assertFullCommit(input.expectedParent);
    const cwd = this.#worktreeRealpath;
    if (cwd === undefined) throw new Error('run workspace has not been created');
    const current = (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
    if (current !== input.expectedParent) throw new Error('workspace HEAD drift detected');
    const staged = (await git(cwd, ['diff', '--cached', '--name-only', '-z'])).stdout;
    if (staged.length > 0) throw new Error('model-created stage is not allowed');
    const diffChanges = parseDiffChanges((await git(cwd, [
      'diff',
      '--name-status',
      '-z',
      '--find-renames',
    ])).stdout);
    const untracked = (await git(cwd, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
    ])).stdout.split('\0').filter(Boolean);
    const changes = [
      ...diffChanges,
      ...untracked.map((path): ParsedChange => ({ kind: 'untracked', path })),
    ];
    const paths = [...new Set(changePaths(changes))].sort();
    const expected = [...new Set(input.expectedPaths)].sort();
    if (JSON.stringify(paths) !== JSON.stringify(expected)) {
      throw new Error('proposal path set does not match the real diff');
    }
    if (paths.length === 0) return { changed: false, commit: current };
    if (
      paths.some((path) =>
        !input.writeScope.some((pattern) => globMatches(pattern, path)))
    ) {
      throw new Error('changed path is outside the frozen write scope');
    }
    validateSubject(input.subject);
    await git(cwd, ['add', '--all', '--', ...paths]);
    const body = sanitizeBody(input.body);
    const message = [
      input.subject,
      body,
      `My-Workflow-Run: ${input.ownership.runId}`,
      `My-Workflow-Activation: ${input.ownership.activationId}`,
      `My-Workflow-Effect: ${input.ownership.effectId}`,
    ].filter((value): value is string => value !== undefined && value.length > 0).join('\n\n');
    await git(cwd, ['commit', '-m', message], {
      GIT_AUTHOR_NAME: 'my-workflow',
      GIT_AUTHOR_EMAIL: 'my-workflow@localhost',
      GIT_COMMITTER_NAME: 'my-workflow',
      GIT_COMMITTER_EMAIL: 'my-workflow@localhost',
    });
    const commit = (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
    const parent = (await git(cwd, ['rev-parse', `${commit}^`])).stdout.trim();
    if (parent !== input.expectedParent) {
      throw new Error('delivery commit parent does not match the expected boundary');
    }
    const committedPaths = changePaths(parseDiffChanges((await git(cwd, [
      'diff-tree',
      '--no-commit-id',
      '--name-status',
      '-z',
      '-r',
      '--find-renames',
      commit,
    ])).stdout));
    try {
      if (
        JSON.stringify([...new Set(committedPaths)].sort())
        !== JSON.stringify(expected)
      ) {
        throw new Error('delivery commit paths do not match the verified proposal');
      }
      const committedMessage = (await git(cwd, [
        'show',
        '-s',
        '--format=%B',
        commit,
      ])).stdout;
      for (const [name, value] of [
        ['Run', input.ownership.runId],
        ['Activation', input.ownership.activationId],
        ['Effect', input.ownership.effectId],
      ] as const) {
        const matches = committedMessage.match(
          new RegExp(`^My-Workflow-${name}: (.+)$`, 'gmu'),
        ) ?? [];
        if (matches.length !== 1 || matches[0] !== `My-Workflow-${name}: ${value}`) {
          throw new Error('commit hook changed protected trailer metadata');
        }
      }
      return { changed: true, commit };
    } catch (error) {
      await git(cwd, ['reset', '--mixed', input.expectedParent]);
      throw error;
    }
  }

  async inspect(): Promise<{
    readonly head: string;
    readonly staged: boolean;
    readonly changes: readonly ParsedChange[];
  }> {
    const cwd = this.#worktreeRealpath;
    if (cwd === undefined) throw new Error('run workspace has not been created');
    const head = (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
    const staged = (await git(cwd, ['diff', '--cached', '--name-only', '-z'])).stdout;
    const changes = parseDiffChanges((await git(cwd, [
      'diff',
      '--name-status',
      '-z',
      '--find-renames',
    ])).stdout);
    const untracked = (await git(cwd, [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
    ])).stdout.split('\0').filter(Boolean);
    return {
      head,
      staged: staged.length > 0,
      changes: [
        ...changes,
        ...untracked.map((path): ParsedChange => ({ kind: 'untracked', path })),
      ],
    };
  }

  async createCommit(input: {
    readonly message: string;
    readonly expectedParent: string;
    readonly expectedPaths: readonly string[];
  }): Promise<string> {
    assertFullCommit(input.expectedParent);
    const cwd = this.#worktreeRealpath;
    if (cwd === undefined) throw new Error('run workspace has not been created');
    const expected = [...new Set(input.expectedPaths)].sort();
    const head = (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
    if (head !== input.expectedParent) throw new Error('commit parent pre-condition failed');
    const staged = (await git(cwd, ['diff', '--cached', '--name-only', '-z'])).stdout;
    if (staged.length > 0) throw new Error('staged changes are not allowed');
    const status = await this.inspect();
    if (
      JSON.stringify(changePaths(status.changes).sort())
      !== JSON.stringify(expected)
    ) {
      throw new Error('commit path pre-condition failed due to TOCTOU');
    }
    let createdCommit: string | undefined;
    try {
      await git(cwd, ['add', '--all', '--', ...expected]);
      await git(cwd, ['commit', '-m', input.message], {
        GIT_AUTHOR_NAME: 'my-workflow',
        GIT_AUTHOR_EMAIL: 'my-workflow@localhost',
        GIT_COMMITTER_NAME: 'my-workflow',
        GIT_COMMITTER_EMAIL: 'my-workflow@localhost',
      });
      const commit = (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
      const parent = (await git(cwd, ['rev-parse', `${commit}^`])).stdout.trim();
      if (parent !== input.expectedParent) {
        throw new Error('commit parent post-condition failed');
      }
      createdCommit = commit;
      const committedPaths = [...new Set(changePaths(parseDiffChanges((await git(cwd, [
        'diff-tree',
        '--no-commit-id',
        '--name-status',
        '-z',
        '-r',
        '--find-renames',
        commit,
      ])).stdout)))].sort();
      if (JSON.stringify(committedPaths) !== JSON.stringify(expected)) {
        throw new Error('commit path post-condition failed');
      }
      const committedMessage = (await git(cwd, [
        'show',
        '-s',
        '--format=%B',
        commit,
      ])).stdout;
      for (const name of ['Run', 'Activation', 'Effect'] as const) {
        const expectedLine = input.message.split(/\r?\n/u).find((line) =>
          line.startsWith(`My-Workflow-${name}: `));
        const actual = committedMessage.match(
          new RegExp(`^My-Workflow-${name}: .+$`, 'gmu'),
        ) ?? [];
        if (
          expectedLine === undefined
          || actual.length !== 1
          || actual[0] !== expectedLine
        ) {
          throw new Error('commit hook changed protected trailer metadata');
        }
      }
      const postStatus = await this.inspect();
      if (postStatus.staged || postStatus.changes.length > 0) {
        throw new Error('commit hook violated workspace post-condition');
      }
      return commit;
    } catch (error) {
      if (
        createdCommit !== undefined
        && (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim() === createdCommit
      ) {
        await git(cwd, ['reset', '--mixed', input.expectedParent]);
      }
      throw error;
    }
  }
}
