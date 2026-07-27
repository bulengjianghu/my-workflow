declare module 'better-sqlite3' {
  interface RunResult {
    readonly changes: number;
  }

  interface Statement {
    run(...parameters: unknown[]): RunResult;
    get(...parameters: unknown[]): unknown;
    all(...parameters: unknown[]): unknown[];
  }

  class Database {
    constructor(path: string);
    pragma(source: string, options?: { readonly simple?: boolean }): unknown;
    exec(source: string): void;
    prepare(source: string): Statement;
    transaction<T extends (...parameters: never[]) => unknown>(callback: T): T;
    close(): void;
  }

  namespace Database {
    type Database = InstanceType<typeof import('better-sqlite3').default>;
  }

  export default Database;
}
