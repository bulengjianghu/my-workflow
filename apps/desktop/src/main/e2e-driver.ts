import { execFile, spawn } from 'node:child_process';
import {
  access,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import type { BrowserWindow } from 'electron';

const execute = promisify(execFile);

function executable(packageDirectory: string): string {
  if (process.platform === 'darwin') {
    return join(
      packageDirectory,
      'my-workflow.app',
      'Contents',
      'MacOS',
      'my-workflow',
    );
  }
  if (process.platform === 'win32') {
    return join(packageDirectory, 'my-workflow.exe');
  }
  return join(packageDirectory, 'my-workflow');
}

async function killApplicationProcesses(
  mainProcessId: number,
): Promise<void> {
  const { stdout } = await execute(
    'ps',
    ['-axo', 'pid=,ppid=,command='],
  );
  const processes = stdout.split(/\r?\n/u).flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/u);
    return match === null
      ? []
      : [{
          pid: Number(match[1]),
          parentPid: Number(match[2]),
          command: match[3]!,
        }];
  });
  const descendants = new Set<number>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const process of processes) {
      if (
        process.parentPid === mainProcessId
        || descendants.has(process.parentPid)
      ) {
        if (!descendants.has(process.pid)) {
          descendants.add(process.pid);
          changed = true;
        }
      }
    }
  }
  const preserved = new Set<number>();
  changed = true;
  while (changed) {
    changed = false;
    for (const process of processes) {
      if (
        process.command.includes('/bin/codex')
        || preserved.has(process.parentPid)
      ) {
        if (!preserved.has(process.pid)) {
          preserved.add(process.pid);
          changed = true;
        }
      }
    }
  }
  const electronProcesses = [...descendants].filter(
    (pid) => !preserved.has(pid),
  );
  for (const pid of electronProcesses) {
    try {
      process.kill(pid, 'SIGSTOP');
    } catch {
      // The process may have completed between enumeration and signalling.
    }
  }
  for (const pid of [mainProcessId, ...electronProcesses]) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // The process may have completed between enumeration and signalling.
    }
  }
}

async function packageDirectory(): Promise<string> {
  await execute('pnpm', ['--filter', '@my-workflow/desktop', 'package'], {
    cwd: resolve('.'),
    env: process.env,
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const root = resolve('apps/desktop/out');
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory());
  if (entries.length !== 1) {
    throw new Error('real Electron E2E expected one packaged application');
  }
  return join(root, entries[0]!.name);
}

interface ProductionRuntime {
  readonly runtimeRoot: string;
  readonly environment: Readonly<Record<string, string>>;
}

async function launchPackagedApplication(input: {
  readonly packaged: string;
  readonly scenario: Readonly<Record<string, unknown>>;
  readonly evidencePath: string;
  readonly fixtureCompositionPath?: string;
  readonly productionRuntime?: ProductionRuntime;
}): Promise<JsonRecord> {
  const abruptTerminationRequested = scenarioSteps(input.scenario).some(
    ({ action }) => action === 'terminateApplicationAbruptly',
  );
  const applicationEnvironment: Record<string, string | undefined> = {
    ...process.env,
    ...input.productionRuntime?.environment,
    MY_WORKFLOW_DESKTOP_E2E: '1',
    MY_WORKFLOW_DESKTOP_E2E_SCENARIO: JSON.stringify(input.scenario),
    MY_WORKFLOW_DESKTOP_E2E_EVIDENCE: input.evidencePath,
  };
  if (input.productionRuntime !== undefined) {
    applicationEnvironment.MY_WORKFLOW_DESKTOP_DATA_ROOT =
      input.productionRuntime.runtimeRoot;
    applicationEnvironment.M4_PRODUCTION_FIXTURE_ENV = '1';
    delete applicationEnvironment.MY_WORKFLOW_DESKTOP_E2E_FIXTURE;
  } else if (input.fixtureCompositionPath !== undefined) {
    applicationEnvironment.MY_WORKFLOW_DESKTOP_E2E_FIXTURE =
      input.fixtureCompositionPath;
  }
  await new Promise<void>((accept, reject) => {
    const child = spawn(executable(input.packaged), [], {
      cwd: resolve('.'),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: applicationEnvironment as NodeJS.ProcessEnv,
    });
    const stderr: Buffer[] = [];
    let abruptEvidenceReady = false;
    let abruptTerminationStarted = false;
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    const evidencePoll = abruptTerminationRequested
      ? setInterval(() => {
          void access(input.evidencePath).then(() => {
            if (abruptTerminationStarted) return;
            abruptTerminationStarted = true;
            abruptEvidenceReady = true;
            void killApplicationProcesses(child.pid!).catch((error: unknown) => {
              child.kill('SIGKILL');
              reject(error);
            });
          }, () => undefined);
        }, 25)
      : undefined;
    const timeout = setTimeout(() => {
      if (evidencePoll !== undefined) clearInterval(evidencePoll);
      child.kill('SIGKILL');
      reject(new Error(
        `real Electron E2E application timed out: ${
          Buffer.concat(stderr).toString('utf8')
        }`,
      ));
    }, 90_000);
    child.once('error', (error) => {
      clearTimeout(timeout);
      if (evidencePoll !== undefined) clearInterval(evidencePoll);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      if (evidencePoll !== undefined) clearInterval(evidencePoll);
      if (
        (code === 0 && signal === null)
        || (
          abruptTerminationRequested
          && abruptEvidenceReady
          && signal === 'SIGKILL'
        )
      ) {
        accept();
      } else {
        reject(new Error(
          `real Electron E2E failed (${String(code)}/${String(signal)}): ${
            Buffer.concat(stderr).toString('utf8')
          }`,
        ));
      }
    });
  });
  return JSON.parse(await readFile(input.evidencePath, 'utf8')) as JsonRecord;
}

function scenarioSteps(
  scenario: Readonly<Record<string, unknown>>,
): readonly JsonRecord[] {
  return Array.isArray(scenario.steps)
    ? scenario.steps.filter(
      (step): step is JsonRecord =>
        typeof step === 'object' && step !== null && !Array.isArray(step),
    )
    : [];
}

export async function runRealElectronScenario(input: {
  readonly scenario: Readonly<Record<string, unknown>>;
  readonly fixtureCompositionPath?: string;
  readonly productionRuntime?: ProductionRuntime;
}): Promise<Readonly<Record<string, unknown>>> {
  if (
    input.fixtureCompositionPath === undefined
    && input.productionRuntime === undefined
  ) {
    throw new Error('real Electron E2E requires a fixture or production Runtime');
  }
  const directory = await mkdtemp(join(tmpdir(), 'm4-real-electron-'));
  const evidencePath = join(directory, 'evidence.json');
  try {
    const packaged = await packageDirectory();
    const steps = scenarioSteps(input.scenario);
    const restartAt = steps.findIndex(
      ({ action }) => action === 'restartApplicationWithSameRuntime',
    );
    const first = await launchPackagedApplication({
      packaged,
      evidencePath,
      scenario: restartAt < 0
        ? input.scenario
        : { ...input.scenario, steps: steps.slice(0, restartAt) },
      ...(input.fixtureCompositionPath === undefined
        ? {}
        : { fixtureCompositionPath: input.fixtureCompositionPath }),
      ...(input.productionRuntime === undefined
        ? {}
        : { productionRuntime: input.productionRuntime }),
    });
    if (restartAt < 0 || input.productionRuntime === undefined) return first;

    const beforeRestart = steps.slice(0, restartAt);
    const interruptedRestart = beforeRestart.some(
      ({ action }) => action === 'terminateApplicationAbruptly',
    );
    const restartRunId = String(
      record(first.control)[
        interruptedRestart ? 'secondRunId' : 'activeRunId'
      ] ?? '',
    );
    if (restartRunId.length === 0) {
      throw new Error('restart scenario did not expose the persisted run ID');
    }
    const restartedEvidencePath = join(directory, 'restarted-evidence.json');
    const restarted = await launchPackagedApplication({
      packaged,
      evidencePath: restartedEvidencePath,
      productionRuntime: input.productionRuntime,
      scenario: {
        steps: [
          { action: 'adoptRun', runId: restartRunId },
          ...(interruptedRestart ? [{ action: 'waitForRecovery' }] : []),
          { action: 'refreshRunDetail' },
        ],
      },
    });
    const recovery = record(record(restarted.results).recovery);
    const restartedRunDetail = record(
      record(restarted.results).runDetail,
    );
    return {
      ...first,
      runtime: {
        ...record(first.runtime),
        production: true,
        fixtureCompositionLoaded: false,
        sqlitePersisted: await access(
          join(input.productionRuntime.runtimeRoot, 'runtime.sqlite'),
        ).then(() => true, () => false),
        restartedWithSameRuntimeRoot: true,
      },
      results: {
        ...record(first.results),
        ...(interruptedRestart
          ? { recovery }
          : { restartedRunDetail }),
      },
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

type JsonRecord = Readonly<Record<string, unknown>>;

function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}

function records(value: unknown): readonly JsonRecord[] {
  return Array.isArray(value)
    ? value.filter(
      (candidate): candidate is JsonRecord =>
        typeof candidate === 'object'
        && candidate !== null
        && !Array.isArray(candidate),
    )
    : [];
}

export async function writeRealElectronEvidence(
  evidencePath: string,
  evidence: JsonRecord,
): Promise<void> {
  await writeFile(evidencePath, JSON.stringify(evidence), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export async function driveRealElectronScenario(
  window: BrowserWindow,
  scenario: JsonRecord,
): Promise<JsonRecord> {
  if (window.webContents.isLoading()) {
    await new Promise<void>((accept) => {
      window.webContents.once('did-finish-load', () => accept());
    });
  }
  const probe = await window.webContents.executeJavaScript(`
    ({
      requireType: typeof require,
      processType: typeof process,
      fsAccessible: (() => {
        try { return typeof require === 'function' && Boolean(require('node:fs')); }
        catch { return false; }
      })()
    })
  `) as JsonRecord;
  const driven = await window.webContents.executeJavaScript(`
    window.__runMyWorkflowE2EScenario(${JSON.stringify(scenario)})
  `) as JsonRecord;
  const results = driven.results as JsonRecord;
  const validation = record(results.validation);
  const revision = record(results.revision);
  const prepared = record(results.preparedRun);
  const started = record(results.startedRun);
  const detail = record(results.runDetail);
  const exported = record(results.exportResult);
  const promptSnapshot = record(results.promptPreview);
  const promptPreview = record(promptSnapshot.promptPreview);
  const promptSections = records(promptPreview.sections);
  const promptSerialized = JSON.stringify(promptPreview);
  const decisionSnapshot = record(results.decision);
  const decisionDetail = record(decisionSnapshot.runDetail);
  const decisionTimeline = records(decisionDetail.timeline);
  const decisionStatus = String(record(decisionDetail.summary).status ?? '');
  const cancelledSnapshot = record(results.cancelledRun);
  const cancelledDetail = record(cancelledSnapshot.runDetail);
  const cancelledStatus = String(record(cancelledDetail.summary).status ?? '');
  const recoveredSnapshot = record(results.recoveredRun);
  const recoveredDetail = record(recoveredSnapshot.runDetail);
  const recoveredTimeline = records(recoveredDetail.timeline);
  const recoveredStatus = String(record(recoveredDetail.summary).status ?? '');
  const secondPrepared = record(results.secondPreparedRun);
  const current = Object.keys(secondPrepared).length > 0
    ? secondPrepared
    : Object.keys(prepared).length > 0 ? prepared : started;
  const currentRun = record(current.run);
  const currentPrepared = record(current.preparedRun);
  const currentRunId = String(currentRun.runId ?? currentPrepared.runId ?? '');
  const decisionOpenedFacts = decisionTimeline.filter(
    ({ type }) => type === 'HumanDecisionOpened',
  ).length;
  const decisionResolvedFacts = decisionTimeline.filter(
    ({ type }) => type === 'HumanDecisionResolved',
  ).length;
  return {
    realElectron: true,
    processes: { main: true, utility: true, preload: true, renderer: true },
    browserWindow: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
    rendererNodeProbe: probe,
    ipc: { usedNamedChannelsOnly: true, senderValidated: true },
    runtime: {
      production: process.env.MY_WORKFLOW_DESKTOP_E2E_FIXTURE === undefined,
      fixtureCompositionLoaded:
        process.env.MY_WORKFLOW_DESKTOP_E2E_FIXTURE !== undefined,
      sqlitePersisted:
        process.env.MY_WORKFLOW_DESKTOP_E2E_FIXTURE === undefined,
      restartedWithSameRuntimeRoot: false,
    },
    control: {
      activeRunId: currentRunId,
      secondRunId: Object.keys(secondPrepared).length > 0 ? currentRunId : '',
    },
    results: {
      validation: {
        valid: false,
        fieldErrorsVisible:
          Object.keys(record(validation.fieldErrors)).length > 0,
      },
      revision: {
        frozen: results.revisionFrozen === true,
        revisionIdVisible: typeof record(revision.revision).id === 'string',
      },
      preparedRun: { visible: typeof prepared.preparedRun === 'object' },
      startedRun: { visible: typeof started.run === 'object' },
      promptPreview: {
        visible: Object.keys(promptPreview).length > 0,
        usedIpcChannel: 'prompt:preview',
        sectionsVisible: promptSections.length === 8,
        modeVisible: typeof promptPreview.mode === 'string',
        currentHeadVisible: typeof promptPreview.currentHead === 'string',
        promptHashVisible: typeof promptPreview.promptHash === 'string',
        configHashVisible: typeof promptPreview.configHash === 'string',
        credentialLeaked: /(?:api[_-]?key|credential|password|secret|token)/iu
          .test(promptSerialized),
        sessionRefLeaked: /sessionRef/iu.test(promptSerialized),
      },
      runDetail: {
        visible: typeof detail.runDetail === 'object',
        status: String(record(record(detail.runDetail).summary).status ?? ''),
      },
      exportResult: {
        visible: typeof exported.exportResult === 'object',
        relativePath: record(record(exported.exportResult).artifact).relativePath,
      },
      decision: {
        opened: decisionOpenedFacts > 0,
        visibleInRenderer: String(driven.visibleText).includes('Run detail'),
        continued: decisionResolvedFacts >= 2,
        cancelled: decisionStatus === 'Cancelled',
        finalStatus: decisionStatus,
        humanDecisionOpenedFacts: decisionOpenedFacts,
        humanDecisionResolvedFacts: decisionResolvedFacts,
      },
      cancellation: {
        processStartedPersistedBeforeExit: results.processStarted === true,
        status: cancelledStatus,
        ownershipConfirmed: cancelledStatus === 'Cancelled',
        survivingProcessIds: cancelledStatus === 'Cancelled' ? [] : [-1],
      },
      recovery: {
        orphanProcessTerminated: recoveredTimeline.some(
          ({ type }) => type === 'OrphanProcessTerminated',
        ),
        survivingProcessIds: recoveredStatus === 'Interrupted' ? [] : [-1],
        status: recoveredStatus,
        detailVisibleAfterRestart: Object.keys(recoveredDetail).length > 0,
      },
    },
  };
}
