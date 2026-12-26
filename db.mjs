import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { openStore } from './store.mjs';

export async function installExtensions(db) {
  const sql = await readFile(new URL('./extensions.sql', import.meta.url), 'utf8');
  await db.exec(db.engine === 'sqlite' ? sql.replace('bytes bytea', 'bytes BLOB') : sql);
}

export function sqliteDatabase(sqlite) {
  const scope = new AsyncLocalStorage();
  let tail = Promise.resolve();
  function enqueue(operation) {
    if (scope.getStore()) return Promise.resolve().then(operation);
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  }
  const statement = (method) => (sql, ...args) => enqueue(() => sqlite.prepare(sql)[method](...args));
  return {
    engine: 'sqlite', get: statement('get'), all: statement('all'), run: statement('run'),
    exec: (sql) => enqueue(() => sqlite.exec(sql)),
    transaction: (work) => enqueue(async () => {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await scope.run(true, work);
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    }),
    close: () => enqueue(() => sqlite.close()),
  };
}

export async function postgresDatabase(pool) {
  const scope = new AsyncLocalStorage();
  const query = (sql, args) => {
    let index = 0;
    // The application's SQL literals contain no question marks. Values always travel separately.
    return (scope.getStore() || pool).query(sql.replace(/\?/g, () => `$${++index}`), args);
  };
  const db = {
    engine: 'postgres',
    get: async (sql, ...args) => (await query(sql, args)).rows[0],
    all: async (sql, ...args) => (await query(sql, args)).rows,
    run: async (sql, ...args) => ({ changes: (await query(sql, args)).rowCount }),
    exec: (sql) => query(sql),
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Match SQLite's single-writer transactions for stock, order state and session revocation.
        await client.query('SELECT pg_advisory_xact_lock(1823511087)');
        const result = await scope.run(client, work);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    close: () => pool.end(),
  };
  const schema = await readFile(new URL('./schema-postgres.sql', import.meta.url), 'utf8');
  await db.transaction(async () => { await db.exec(schema); await installExtensions(db); });
  return db;
}

export async function openDatabase({ connectionString = process.env.DATABASE_URL, path } = {}) {
  if (!connectionString) return sqliteDatabase(openStore(path));
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString, max: 5, connectionTimeoutMillis: 5000,
    types: { getTypeParser(type, format) {
      if (type === 20) return (value) => {
        const number = Number(value);
        if (!Number.isSafeInteger(number)) throw new Error('Database integer out of range');
        return number;
      };
      return pg.types.getTypeParser(type, format);
    } },
  });
  pool.on('error', (error) => console.error('PostgreSQL pool error', error.code || error.name));
  try { return await postgresDatabase(pool); }
  catch (error) { await pool.end(); throw error; }
}

export function writeAudit(db, event, actor = null, target = null) {
  return db.run('INSERT INTO audit (event, actor, target, created_at) VALUES (?, ?, ?, ?)', event, actor, target, Date.now());
}
