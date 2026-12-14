/**
 * Adattatore SQLite per Node (node:sqlite, incluso in Node senza dipendenze).
 * È quello che gira sul Raspberry Pi della festa e in sviluppo.
 * Su Cloudflare si usa invece D1, con la stessa interfaccia Db.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db, Statement } from '../db.ts';

export const CARTELLA_MIGRAZIONI = fileURLToPath(new URL('../../migrations/', import.meta.url));

const valori = (params?: unknown[]) => (params ?? []) as SQLInputValue[];

export function apriDatabase(percorso: string): Db & { chiudi(): void } {
  const sqlite = new DatabaseSync(percorso);
  sqlite.exec('PRAGMA foreign_keys = ON');
  if (percorso !== ':memory:') sqlite.exec('PRAGMA journal_mode = WAL');
  sqlite.exec('PRAGMA busy_timeout = 5000');

  const eseguiTutte = (s: Statement) => sqlite.prepare(s.sql).all(...valori(s.params)) as Record<string, unknown>[];

  return {
    async all<T>(sql: string, params?: unknown[]) {
      return sqlite.prepare(sql).all(...valori(params)) as T[];
    },
    async get<T>(sql: string, params?: unknown[]) {
      return sqlite.prepare(sql).get(...valori(params)) as T | undefined;
    },
    async run(sql: string, params?: unknown[]) {
      const r = sqlite.prepare(sql).run(...valori(params));
      return { changes: Number(r.changes) };
    },
    async batch(istruzioni: Statement[]) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const risultati = istruzioni.map(eseguiTutte);
        sqlite.exec('COMMIT');
        return risultati;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
    chiudi() {
      sqlite.close();
    },
  };
}

/** Applica in ordine le migrazioni non ancora eseguite. Restituisce quelle applicate. */
export async function migra(db: Db, cartella = CARTELLA_MIGRAZIONI): Promise<string[]> {
  await db.run('CREATE TABLE IF NOT EXISTS _migrazioni (nome TEXT PRIMARY KEY, applicata_at TEXT NOT NULL)');
  const fatte = new Set((await db.all<{ nome: string }>('SELECT nome FROM _migrazioni')).map((r) => r.nome));
  const file = readdirSync(cartella).filter((f) => f.endsWith('.sql')).sort();
  const applicate: string[] = [];
  for (const nome of file) {
    if (fatte.has(nome)) continue;
    const testo = readFileSync(join(cartella, nome), 'utf8');
    const istruzioni = dividiSql(testo).map((sql) => ({ sql }));
    istruzioni.push({ sql: "INSERT INTO _migrazioni (nome, applicata_at) VALUES ('" + nome.replace(/'/g, "''") + "', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))" });
    // Ricostruire una tabella (la procedura raccomandata da SQLite per cambiare
    // vincoli) richiede le chiavi esterne spente: altrimenti il DROP TABLE
    // cancellerebbe a cascata le righe collegate. Alla fine si ricontrollano.
    const ricostruzione = testo.startsWith('-- cumpa:ricostruzione');
    if (ricostruzione) await db.run('PRAGMA foreign_keys = OFF');
    try {
      await db.batch(ricostruzione ? [...istruzioni, { sql: 'PRAGMA foreign_key_check' }] : istruzioni);
      if (ricostruzione) {
        const violazioni = await db.all('PRAGMA foreign_key_check');
        if (violazioni.length) throw new Error(`Migrazione ${nome}: chiavi esterne non valide ${JSON.stringify(violazioni)}`);
      }
    } finally {
      if (ricostruzione) await db.run('PRAGMA foreign_keys = ON');
    }
    applicate.push(nome);
  }
  return applicate;
}

/** Divide un file SQL in istruzioni, ignorando i commenti di riga. */
export function dividiSql(testo: string): string[] {
  return testo
    .split('\n')
    .filter((riga) => !riga.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}
