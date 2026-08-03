# h5player phase-6 scenario (S0 frozen assets)

> Work package: [双模型端到端场景能力闭环实施计划 §7 S0](../../../docs/plan/双模型端到端场景能力闭环实施计划.md)
> Owner (write): Model A / Test (Claude Code)
> Status: frozen fixtures only; no production wiring exists yet. The runnable driver
> (`scripts/run-h5player-phase6-scenario.mjs`, `run-scenario.test.ts`) is S6 scope and does not
> exist in this work package.

## What this directory freezes

- `scenario.json` — target repository resolution rule (`H5PLAYER_REPOSITORY` only, no absolute
  path stored), the frozen baseline commit, the frozen plan-source commit/path/hash facts, the
  historical-Test-evidence commit (oracle only), the frozen Test/Impl write scopes, the frozen
  final gate list, and the required collaboration round.
- `expected-red.json` — the mechanically extracted 49-entry RED ledger (exact `fullName` test IDs
  across exactly 3 spec files), the existing GREEN count (457 of 506), and the ledger rules
  (no additional failures, no unregistered SKIP).
- `definition.json` — a `DefinitionRevision`-shaped workflow input (validated against
  `packages/contracts/src/schemas.ts` `definitionRevisionSchema`, minus the system-assigned
  `id`/`contentHash`/`createdAt`) with two agent nodes (`test`, `impl`) and one
  `collaborationByRequester` entry authorizing `impl` to request `test`.
- `run-inputs.json` — the frozen `input:h5player-phase6-plan` text referenced by both nodes'
  `inputIds`, itself only a pointer to the immutable plan commit/path — not a copy of the plan's
  full prose.

## How the baseline, plan-source, and historical-evidence facts were confirmed

All three commits were confirmed to exist as real `commit` Git objects inside the repository at
the path referenced by `H5PLAYER_REPOSITORY`, with the following mechanical checks (all
reproducible against the immutable commits regardless of the current checkout state):

```bash
git cat-file -t a7eb515ba87098d0cf93ad50ff25375ce23c656b   # commit
git cat-file -t abec035eaa373c80a8588b0834109b15d5e9745c   # commit
git cat-file -t 5deb2d64e266513dd5e659a62486c8a6d0d3e442   # commit
git merge-base --is-ancestor a7eb515ba87098d0cf93ad50ff25375ce23c656b abec035eaa373c80a8588b0834109b15d5e9745c
git merge-base --is-ancestor a7eb515ba87098d0cf93ad50ff25375ce23c656b 5deb2d64e266513dd5e659a62486c8a6d0d3e442
git ls-tree -r a7eb515ba87098d0cf93ad50ff25375ce23c656b --name-only | grep solution-phase6-strategy-dependency-inversion
git ls-tree -r fdabccd77a6865ebf6e51424d36cc5478d8e2242 --name-only | grep solution-pipeline/solution-phase6
git ls-tree -r 5deb2d64e266513dd5e659a62486c8a6d0d3e442 --name-only | grep solution-pipeline/solution-phase6
git diff a7eb515...:docs/plan/solution-phase6-strategy-dependency-inversion-execution-plan.md \
         5deb2d6...:docs/plan/solution-pipeline/solution-phase6-strategy-dependency-inversion-execution-plan.md
```

The last diff shows the migrating commit is not a pure link rewrite: item 5 of the frozen §4.2
contract is rewritten (narrower `vod-load` handle sharing rule across the Mp4/Hls Load fragments,
plus an explicit `Flv Load` exclusion), which is why `scenario.json` records
`contractRevisionBeyondMigration` explicitly instead of treating the two paths as equivalent text.

## How the 49-entry RED ledger was extracted (mechanically, not by reading prose)

The historical Test evidence commit's own note documents a `457/49` split by file
(`23`/`17`/`9`), but per the work package instructions that split is **not** an acceptable
ledger — full test IDs were required. They were obtained by actually running the test suite at
that immutable commit:

1. Created a detached `git worktree` for `abec035eaa373c80a8588b0834109b15d5e9745c` in a scratch
   directory **outside** the target repository's checkout (the checkout itself was never
   modified, stashed, reset, or cleaned).
2. Because the workspace-linked packages (`@h5player/domain`, `@h5player/framework`,
   `@h5player/player`, `@h5player/share`) are normally symlinked from the repository's own
   `node_modules` back to `packages/*` by path, a naive `node_modules` symlink from the dirty
   current checkout would silently resolve those workspace packages to the *current* checkout's
   sources instead of the historical commit's sources. The worktree's `node_modules` was rebuilt
   so every third-party package is linked from the checkout's `node_modules`, but the four
   `@h5player/*` scoped entries are relinked to the **worktree's own** `packages/*` sources.
3. Ran `vitest --run --project player --reporter=json --outputFile=<scratch>/result.json`
   (vitest 2.1.9, Node v20.19.0) and parsed the JSON reporter's `testResults[].assertionResults`
   for every `status === 'failed'` entry, keeping `ancestorTitles`, `title`, and vitest's own
   `fullName` (`ancestorTitles.join(' ') + ' ' + title`).
4. The run reported `numTotalTests: 506`, `numPassedTests: 457`, `numFailedTests: 49`, and the
   only files with any failing assertion were exactly `fragmentHandle.spec.ts` (17),
   `strategyDependencyBoundary.spec.ts` (9), and `strategyFactChannel.spec.ts` (23) — matching the
   historical note's per-file split exactly, but now backed by 49 concrete `fullName` values
   instead of a count.
5. The temporary worktree was removed afterward (`git worktree remove`); the target repository's
   working tree and `.git` state were re-checked with `git status --short` and confirmed
   unchanged before and after extraction.

`expected-red.json.extraction` records the exact command, tool versions, and the git blob SHA of
each of the 3 spec files at the source commit, so the extraction can be independently repeated
against the same immutable commit.

## Real writer capability findings (from the two V0.1-cli capability tests)

`tests/capability/V0.1-cli/claude-workspace-writer.test.ts` and
`codex-workspace-writer.test.ts` each ran real `start` + `resume` against the real `claude` and
`codex` CLIs (proxied through `127.0.0.1:7897`) in a scratch Git repository, and both pass. Two
concrete findings from that real execution, relevant to the S1 Adapter design (G03/G04):

- **Codex**: `codex exec resume` exposes no `-a`/`-s` flags and does **not** inherit the `start`
  session's `-s workspace-write` sandbox — an unmodified resume answers file-write requests with
  "current read-only environment". The writer profile is only restored on resume via an explicit
  `-c sandbox_mode="workspace-write" -c approval_policy="never"` override. The currently shipped
  `packages/adapters/src/codex/codex-cli-adapter.ts` `buildResumeSpec` does not pass this
  override, so as shipped its resume path would silently fall back to read-only.
- **Claude**: `--permission-mode dontAsk` (the mode the shipped
  `packages/adapters/src/claude/claude-cli-adapter.ts` already uses) denies `Write`/`Edit`
  outright ("Permission to use Edit has been denied because Claude Code is running in don't ask
  mode") even when `--tools` explicitly lists them as available tools. `--permission-mode
  acceptEdits` is the mode that actually authorizes them. The shipped adapter's fixed `--tools ""`
  additionally disables every tool, which is the documented G03 gap.

These are test-file-local implementation details (not new shared helpers) and do not change any
`packages/**` source; they are evidence for the S1 reviewer/Model B, not a production fix.

## Local verification reference (not a fixture value)

The work package's local verification value for `H5PLAYER_REPOSITORY` is
`/Users/techbosch/Documents/work2/h5player`. This path is documentation only — it is not written
into any `.json` fixture in this directory. A real run resolves the repository exclusively from
the `H5PLAYER_REPOSITORY` environment variable:

```bash
H5PLAYER_REPOSITORY=/Users/techbosch/Documents/work2/h5player \
HTTP_PROXY=http://127.0.0.1:7897 \
HTTPS_PROXY=http://127.0.0.1:7897 \
ALL_PROXY=http://127.0.0.1:7897 \
pnpm test:scenario:h5player-phase6
```

That script and its `test:scenario:h5player-phase6` package script do not exist yet — they are
S6 deliverables. This directory only freezes the data those future assets must consume.

## Ownership and scope

Only Model A / Test may create or modify the five files in this directory during S0, per the work
package's file-ownership constraint. Model B / Impl must not modify any file here in S0, S1, or
any later work package unless a reviewer explicitly reopens this scenario's contract.
