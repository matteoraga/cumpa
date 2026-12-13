/**
 * Accesso al database, uguale su Cloudflare D1 e su SQLite locale (Node).
 * Tutto è asincrono perché D1 lo è; l'adattatore Node avvolge node:sqlite.
 */
export interface Statement {
  sql: string;
  params?: unknown[];
}

export interface RunResult {
  changes: number;
}

export interface Db {
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<RunResult>;
  /**
   * Esegue le istruzioni in un'unica transazione: o tutte o nessuna.
   * Restituisce le righe prodotte da ciascuna (utile con RETURNING).
   */
  batch(statements: Statement[]): Promise<Record<string, unknown>[][]>;
}

export function sql(text: string, ...params: unknown[]): Statement {
  return { sql: text, params };
}
