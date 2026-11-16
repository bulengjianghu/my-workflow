import pg from "pg";

/** 能跑 SQL 的东西：连接池或事务里的连接。 */
export interface Queryable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query<R extends pg.QueryResultRow = any>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
}

/** 事务里的连接（只是语义标记：拿到 Tx 的代码都在 runWrite / withTx 的事务里）。 */
export type Tx = Queryable & { readonly __tx: true };

const TIMESTAMPTZ_OID = 1184;
const NUMERIC_OID = 1700;
const INT8_OID = 20;

/** 时间以 ISO 字符串进出；bigint（event.id）保持字符串；numeric 转 number。 */
const types = {
  getTypeParser: ((oid: number, format?: string) => {
    if (oid === TIMESTAMPTZ_OID) return (v: string) => new Date(v).toISOString();
    if (oid === NUMERIC_OID) return (v: string) => Number(v);
    if (oid === INT8_OID) return (v: string) => v;
    return pg.types.getTypeParser(oid, format as "text");
  }) as typeof pg.types.getTypeParser,
};

export interface PoolOptions {
  connectionString: string;
  /** 指定 search_path（测试每个文件一个独立 schema） */
  schema?: string;
  max?: number;
}

export type Db = pg.Pool;

export function createPool(opts: PoolOptions): Db {
  return new pg.Pool({
    connectionString: opts.connectionString,
    max: opts.max ?? 10,
    options: opts.schema ? `-c search_path="${opts.schema}"` : undefined,
    types,
  });
}

/** 在一个事务里跑 fn；抛错回滚。只读多表一致性读也可以用它。 */
export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("begin");
    const out = await fn(client as unknown as Tx);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
