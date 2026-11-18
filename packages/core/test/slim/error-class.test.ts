import { describe, expect, it } from "vitest";
import { toErrEnvelope } from "../../src/tools/invoke.ts";
import { PortError } from "../../src/ports/index.ts";
import { classOf, GixError } from "../../src/tools/result.ts";

/** 精简改造 D1：错误信封带 class（input / unsupported / transient） */
describe("错误分类", () => {
  it("PortError → transient；bad_input → input；unsupported → unsupported；GixError 可自带分类；未知异常 → transient", () => {
    expect(toErrEnvelope(new PortError("gitlab", "超时"))).toMatchObject({ code: "port_error", class: "transient" });
    expect(toErrEnvelope(new GixError("bad_input", "x", "y"))).toMatchObject({ class: "input" });
    expect(toErrEnvelope(new GixError("port_error", "x", "y"))).toMatchObject({ class: "transient" });
    expect(toErrEnvelope(new GixError("unsupported", "本地项目没有 CI", "人定"))).toMatchObject({ class: "unsupported" });
    expect(toErrEnvelope(new GixError("task_closed", "x", "y", undefined, "unsupported"))).toMatchObject({ class: "unsupported" });
    expect(toErrEnvelope(Object.assign(new Error("dup"), { code: "23505" }))).toMatchObject({ code: "conflict", class: "input" });
    expect(toErrEnvelope(new Error("boom"))).toMatchObject({ code: "internal", class: "transient" });
    expect(classOf("not_found")).toBe("input");
    expect(classOf("no_ci")).toBe("unsupported"); // 本地托管项目取 CI
  });
});
