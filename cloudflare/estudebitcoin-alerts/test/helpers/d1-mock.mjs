import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  "../../migrations/0001_init.sql"
);

class D1PreparedStatementMock {
  constructor(sqlite, sql, params = []) {
    this._sqlite = sqlite;
    this._sql = sql;
    this._params = params;
  }

  bind(...params) {
    return new D1PreparedStatementMock(this._sqlite, this._sql, params);
  }

  async first(colName) {
    const stmt = this._sqlite.prepare(this._sql);
    const row = stmt.get(...this._params);
    if (!row) return null;
    if (colName) return row[colName] ?? null;
    return row;
  }

  async all() {
    const stmt = this._sqlite.prepare(this._sql);
    const results = stmt.all(...this._params);
    return { results, success: true };
  }

  async run() {
    const stmt = this._sqlite.prepare(this._sql);
    const trimmed = this._sql.trim().toUpperCase();
    if (trimmed.includes("RETURNING")) {
      const results = stmt.all(...this._params);
      return {
        results,
        success: true,
        meta: { changes: results.length },
      };
    }
    const info = stmt.run(...this._params);
    return {
      results: [],
      success: true,
      meta: { changes: Number(info.changes || 0) },
    };
  }
}

export function createD1Mock() {
  const sqlite = new DatabaseSync(":memory:");
  const sql = fs.readFileSync(MIGRATION_PATH, "utf8");
  sqlite.exec(sql);

  return {
    sqlite,
    prepare(query) {
      return new D1PreparedStatementMock(sqlite, query);
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const st of statements) {
          out.push(await st.run());
        }
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };
}
