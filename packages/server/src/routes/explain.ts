import type { FastifyInstance } from "fastify";
import type { ServiceDeps } from "@gix3/core";

/**
 * 图解托管（W1 写）：GET /explain/<task>/<plan|verify>/v<n> → <dataDir>/explain/ 下的 HTML（G7）。
 * W0 只留挂载点。
 */
export function registerExplainRoutes(_app: FastifyInstance, _deps: ServiceDeps): void {}
