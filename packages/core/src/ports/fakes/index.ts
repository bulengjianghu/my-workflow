import type { Ports } from "../index.ts";
import { FakeGitLab } from "./gitlab.ts";
import { FakeGitLocal } from "./git-local.ts";
import { FakeLocalSmoke } from "./local-smoke.ts";
import { FakeRemote } from "./remote.ts";

export { FakeGitLab, FakeGitLocal, FakeLocalSmoke, FakeRemote };

export interface FakePorts extends Ports {
  gitlab: FakeGitLab;
  remote: FakeRemote;
  localSmoke: FakeLocalSmoke;
  gitLocal: FakeGitLocal;
}

export const createFakePorts = (): FakePorts => ({
  gitlab: new FakeGitLab(),
  remote: new FakeRemote(),
  localSmoke: new FakeLocalSmoke(),
  gitLocal: new FakeGitLocal(),
});
