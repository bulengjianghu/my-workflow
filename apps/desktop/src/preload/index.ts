import { contextBridge, ipcRenderer } from 'electron';

const invoke = (channel: string) => (payload: unknown): Promise<unknown> =>
  ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('myWorkflow', Object.freeze({
  validateDefinition: invoke('definition:validate'),
  createDefinitionRevision: invoke('definition:create-revision'),
  getDefinitionRevision: invoke('definition:get-revision'),
  prepareRun: invoke('run:prepare'),
  previewPrompt: invoke('prompt:preview'),
  startRun: invoke('run:start'),
  cancelRun: invoke('run:cancel'),
  submitHumanDecision: invoke('run:submit-human-decision'),
  getRunDetail: invoke('run:get-detail'),
  exportRunMarkdown: invoke('run:export-markdown'),
}));

if (process.env.MY_WORKFLOW_DESKTOP_E2E === '1') {
  contextBridge.exposeInMainWorld('__myWorkflowE2EEnabled', true);
}
