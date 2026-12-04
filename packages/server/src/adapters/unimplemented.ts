import { PortError, type Ports } from "@gix3/core";

/** 尚未接入真实现的端口：任何调用抛 PortError（服务能起、工具会返回 port_error）。 */
function notWired<T extends object>(port: string): T {
  return new Proxy({} as T, {
    get: (_t, prop) => async () => {
      throw new PortError(port, `${String(prop)} 尚未接入真实现`);
    },
  });
}

export const unimplementedPorts = (): Ports => ({
  gitlab: notWired("gitlab"),
  github: notWired("github"),
  remote: notWired("remote"),
  localSmoke: notWired("localSmoke"),
  gitLocal: notWired("gitLocal"),
  runner: notWired("runner"),
  reviewer: notWired("reviewer"),
  arch: notWired("arch"),
});
