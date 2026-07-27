declare module 'better-sqlite3' {
  class Database {
    constructor(path: string);
    pragma(source: string, options?: { readonly simple?: boolean }): unknown;
    close(): void;
  }

  export default Database;
}
