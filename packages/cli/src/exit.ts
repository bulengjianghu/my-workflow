/**
 * 第二轮 R4（L-91）：输出写完再退出。stdout 接管道时 Node 是异步写的，直接 process.exit 会把还没写出去的尾巴丢掉
 * （`gix3 call … | python` 在 48KB 左右截断、JSON 解不开）。写一个空块等它的回调——同一个流按顺序写，回调到了前面的都写出去了。
 */
export function flushed(stream: NodeJS.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (stream.destroyed || !stream.writable) return resolve();
    stream.write("", () => resolve());
  });
}

/** 等 stdout / stderr 都写完再以 code 退出 */
export async function exitAfterFlush(code: number): Promise<never> {
  await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  process.exit(code);
}
