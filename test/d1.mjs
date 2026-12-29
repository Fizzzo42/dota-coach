// Minimal D1 implementation on top of node:sqlite for tests.
import { DatabaseSync } from "node:sqlite";

const norm = (v) => (v === undefined ? null : typeof v === "boolean" ? Number(v) : v);
export function createD1(schema = "") {
  const db = new DatabaseSync(":memory:");
  if (schema) db.exec(schema);
  const stmt = (sql, args = []) => {
    const exec = () => {
      const s = db.prepare(sql);
      if (s.columns().length) {
        const results = s.all(...args).map((r) => ({ ...r }));
        const c = db.prepare("SELECT changes() c, last_insert_rowid() id").get();
        return { success: true, results, meta: { changes: Number(c.c), last_row_id: Number(c.id), rows_read: results.length, rows_written: 0, duration: 0 } };
      }
      const r = s.run(...args);
      return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid), rows_read: 0, rows_written: Number(r.changes), duration: 0 } };
    };
    return {
      bind: (...a) => stmt(sql, a.map(norm)),
      first: async (col) => { const r = exec().results[0]; return r ? (col ? r[col] : r) : null; },
      all: async () => exec(),
      run: async () => exec(),
      raw: async () => exec().results.map((r) => Object.values(r)),
      _exec: exec,
    };
  };
  return {
    sqlite: db,
    prepare: (sql) => stmt(sql),
    exec: async (sql) => { db.exec(sql); return { count: 1, duration: 0 }; },
    batch: async (list) => {
      db.exec("BEGIN");
      try { const out = list.map((s) => s._exec()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
}
