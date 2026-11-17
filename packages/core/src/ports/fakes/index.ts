import type { Ports } from "../index.ts";
import { FakeGitLab } from "./gitlab.ts";
import { FakeGitLocal } from "./git-local.ts";
import { FakeLocalSmoke } from "./local-smoke.ts";
import { FakeRemote } from "./remote.ts";
import { FakeRunner } from "./runner.ts";

export { FakeGitLab, FakeGitLocal, FakeLocalSmoke, FakeRemote, FakeRunner };

export interface FakePorts extends Ports {
  gitlab: FakeGitLab;
  remote: FakeRemote;
  localSmoke: FakeLocalSmoke;
  gitLocal: FakeGitLocal;
  runner: FakeRunner;
}

export const createFakePorts = (): FakePorts => ({
  gitlab: new FakeGitLab(),
  remote: new FakeRemote(),
  localSmoke: new FakeLocalSmoke(),
  gitLocal: new FakeGitLocal(),
  runner: new FakeRunner(),
});
