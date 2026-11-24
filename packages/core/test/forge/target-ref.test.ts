import { describe, expect, it } from "vitest";
import { targetRefFor } from "../../src/forge/index.ts";
import { targetRefOf } from "../../src/modules/runner/service.ts";
import type { Project } from "../../src/domain/entities.ts";

/**
 * 融合 W2 裁决「本地托管的目标分支口径」：执行机注入的 $GIX_TARGET_REF 与合入门回退到本机算改动文件（gate/service.ts）
 * 用同一个函数 targetRefFor——本地托管用分支名，GitLab 用 origin/<分支>。
 */
describe("目标分支引用的口径 targetRefFor", () => {
  it("本地托管 = 分支名；GitLab = origin/<分支>；没有分支 → null", () => {
    expect(targetRefFor({ forge: "local" }, "main")).toBe("main");
    expect(targetRefFor({ forge: "local" }, "release/1.0")).toBe("release/1.0");
    expect(targetRefFor({ forge: "gitlab" }, "release/1.0")).toBe("origin/release/1.0");
    expect(targetRefFor({ forge: "gitlab" }, null)).toBeNull();
    expect(targetRefFor({ forge: "local" }, "")).toBeNull();
  });
  it("执行机的 targetRefOf 没有 MR 时按项目默认分支、走同一口径", async () => {
    const ctx = {} as never;
    expect(await targetRefOf(ctx, { forge: "local", default_branch: "trunk" } as Project, null)).toBe("trunk");
    expect(await targetRefOf(ctx, { forge: "gitlab", default_branch: "main" } as Project, null)).toBe("origin/main");
    expect(await targetRefOf(ctx, { forge: "gitlab", default_branch: "" } as Project, null)).toBeNull();
  });
});
