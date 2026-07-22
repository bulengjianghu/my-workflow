import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('myWorkflow', Object.freeze({}));
