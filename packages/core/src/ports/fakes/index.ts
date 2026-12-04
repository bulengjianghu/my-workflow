import type { Ports } from "../index.ts";
import { FakeGitLab } from "./gitlab.ts";
import { FakeGitLocal } from "./git-local.ts";
import { FakeLocalSmoke } from "./local-smoke.ts";
import { FakeRemote } from "./remote.ts";
import { FakeRunner } from "./runner.ts";
import { FakeReviewer } from "./reviewer.ts";
import { FakeArch } from "./arch.ts";

export { FakeGitLab, FakeGitLocal, FakeLocalSmoke, FakeRemote, FakeRunner, FakeReviewer, FakeArch };

export interface FakePorts extends Ports {
  gitlab: FakeGitLab;
  /** GitHub 托管（GH-D1）：和 gitlab 各一个实例，GitHub 项目的测试灌在它上面 */
  github: FakeGitLab;
  remote: FakeRemote;
  localSmoke: FakeLocalSmoke;
  gitLocal: FakeGitLocal;
  runner: FakeRunner;
  reviewer: FakeReviewer;
  arch: FakeArch;
}

export const createFakePorts = (): FakePorts => ({
  gitlab: new FakeGitLab(),
  github: new FakeGitLab(),
  remote: new FakeRemote(),
  localSmoke: new FakeLocalSmoke(),
  gitLocal: new FakeGitLocal(),
  runner: new FakeRunner(),
  reviewer: new FakeReviewer(),
  arch: new FakeArch(),
});
