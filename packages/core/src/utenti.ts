import type { Db } from './db.ts';
import { nonAutorizzato, nonTrovato, richiesta, conflitto, vietato } from './errori.ts';

export type Ruolo = 'admin' | 'cassa' | 'cucina';
export const RUOLI: readonly Ruolo[] = ['admin', 'cassa', 'cucina'];

export interface Utente {
  id: string;
  username: string;
  ruolo: Ruolo;
  /** Categorie che questa cassa può vendere; null = tutte */
  categorieCassa: string[] | null;
}

const ITERAZIONI = 210_000;
const DURATA_SESSIONE_ORE = 16;
const enc = new TextEncoder();

function b64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}
function daB64(testo: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(testo), (c) => c.charCodeAt(0));
}
function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function pbkdf2(password: string, sale: Uint8Array<ArrayBuffer>, iterazioni: number): Promise<Uint8Array> {
  const chiave = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: sale, iterations: iterazioni },
    chiave,
    256,
  );
  return new Uint8Array(bits);
}

/** PBKDF2-SHA256 con WebCrypto: funziona identico su Node e su Cloudflare Workers. */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 10) throw richiesta('password_corta', 'La password deve avere almeno 10 caratteri');
  const sale = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, sale, ITERAZIONI);
  return `pbkdf2-sha256$${ITERAZIONI}$${b64(sale)}$${b64(hash)}`;
}

export async function verificaPassword(password: string, salvato: string): Promise<boolean> {
  const [alg, iter, sale, atteso] = salvato.split('$');
  if (alg !== 'pbkdf2-sha256' || !iter || !sale || !atteso) return false;
  const calcolato = await pbkdf2(password, daB64(sale), Number(iter));
  const riferimento = daB64(atteso);
  if (calcolato.length !== riferimento.length) return false;
  let diff = 0;
  for (let i = 0; i < calcolato.length; i++) diff |= calcolato[i]! ^ riferimento[i]!;
  return diff === 0;
}

async function hashToken(token: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(token)));
}

interface RigaUtente {
  id: string;
  username: string;
  ruolo: Ruolo;
  categorie_cassa: string | null;
  password_hash: string;
  attivo: number;
}

function daRiga(r: RigaUtente): Utente {
  return {
    id: r.id,
    username: r.username,
    ruolo: r.ruolo,
    categorieCassa: r.categorie_cassa ? (JSON.parse(r.categorie_cassa) as string[]) : null,
  };
}

export async function creaUtente(
  db: Db,
  dati: { username: string; password: string; ruolo: Ruolo; categorieCassa?: string[] | null },
): Promise<Utente> {
  const username = dati.username.trim();
  if (!/^[\p{L}\p{N}._-]{3,40}$/u.test(username)) {
    throw richiesta('username_non_valido', 'Nome utente: da 3 a 40 caratteri, lettere, numeri, punto, trattino');
  }
  if (!RUOLI.includes(dati.ruolo)) throw richiesta('ruolo_non_valido');
  const esistente = await db.get('SELECT id FROM utenti WHERE username = ?', [username]);
  if (esistente) throw conflitto('username_esistente', 'Nome utente già in uso');
  const id = crypto.randomUUID();
  const categorie = dati.categorieCassa?.length ? JSON.stringify(dati.categorieCassa) : null;
  await db.run(
    'INSERT INTO utenti (id, username, password_hash, ruolo, categorie_cassa) VALUES (?, ?, ?, ?, ?)',
    [id, username, await hashPassword(dati.password), dati.ruolo, categorie],
  );
  return { id, username, ruolo: dati.ruolo, categorieCassa: dati.categorieCassa?.length ? dati.categorieCassa : null };
}

export type UtenteGestione = Utente & { attivo: boolean };

export async function elencoUtenti(db: Db): Promise<UtenteGestione[]> {
  const righe = await db.all<RigaUtente>('SELECT * FROM utenti ORDER BY ruolo, username');
  return righe.map((r) => ({ ...daRiga(r), attivo: r.attivo === 1 }));
}

/**
 * Modifica ruolo, categorie, stato o password di un utente. Chi cambia la
 * password o viene disattivato perde le sessioni aperte. Non si può lasciare
 * il sistema senza un amministratore attivo.
 */
export async function aggiornaUtente(
  db: Db,
  chi: Utente,
  id: string,
  dati: { ruolo?: unknown; categorieCassa?: unknown; attivo?: unknown; password?: unknown },
): Promise<UtenteGestione> {
  const r = await db.get<RigaUtente>('SELECT * FROM utenti WHERE id = ?', [id]);
  if (!r) throw nonTrovato('utente_non_trovato');
  const ruolo = dati.ruolo !== undefined ? (dati.ruolo as Ruolo) : r.ruolo;
  if (!RUOLI.includes(ruolo)) throw richiesta('ruolo_non_valido');
  const attivo = dati.attivo !== undefined ? (dati.attivo ? 1 : 0) : r.attivo;
  let categorie = r.categorie_cassa;
  if (dati.categorieCassa !== undefined) {
    if (dati.categorieCassa !== null && !Array.isArray(dati.categorieCassa)) throw richiesta('categorie_non_valide');
    const elenco = (dati.categorieCassa ?? []).map(String);
    categorie = elenco.length ? JSON.stringify(elenco) : null;
  }

  const perdeAdmin = r.ruolo === 'admin' && r.attivo === 1 && (ruolo !== 'admin' || attivo !== 1);
  if (perdeAdmin) {
    if (id === chi.id) throw vietato('Non puoi togliere a te stesso i permessi di amministratore');
    const altri = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM utenti WHERE ruolo = 'admin' AND attivo = 1 AND id <> ?", [id]);
    if (!altri?.n) throw conflitto('ultimo_admin', 'Serve almeno un amministratore attivo');
  }

  const nuovaPassword = dati.password !== undefined ? await hashPassword(String(dati.password)) : null;
  const istruzioni = [
    {
      sql: 'UPDATE utenti SET ruolo = ?, categorie_cassa = ?, attivo = ?, password_hash = COALESCE(?, password_hash) WHERE id = ?',
      params: [ruolo, categorie, attivo, nuovaPassword, id],
    },
  ];
  if (nuovaPassword || attivo === 0 || ruolo !== r.ruolo) istruzioni.push({ sql: 'DELETE FROM sessioni WHERE utente_id = ?', params: [id] });
  await db.batch(istruzioni);
  return { ...daRiga({ ...r, ruolo, categorie_cassa: categorie, attivo }), attivo: attivo === 1 };
}

export async function contaUtenti(db: Db): Promise<number> {
  const r = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM utenti');
  return r?.n ?? 0;
}

/** Restituisce il token di sessione da mettere nel cookie. */
export async function login(db: Db, username: string, password: string): Promise<{ token: string; utente: Utente }> {
  const riga = await db.get<RigaUtente>('SELECT * FROM utenti WHERE username = ?', [username.trim()]);
  // Verifica comunque una password per non rivelare, dai tempi, se l'utente esiste
  const valida = riga
    ? await verificaPassword(password, riga.password_hash)
    : await verificaPassword(password, 'pbkdf2-sha256$210000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
  if (!riga || !valida || riga.attivo !== 1) throw nonAutorizzato('Nome utente o password errati');

  const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]!);
  const scade = new Date(Date.now() + DURATA_SESSIONE_ORE * 3600_000).toISOString();
  await db.batch([
    { sql: "DELETE FROM sessioni WHERE scade_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')" },
    { sql: 'INSERT INTO sessioni (token_hash, utente_id, scade_at) VALUES (?, ?, ?)', params: [await hashToken(token), riga.id, scade] },
  ]);
  return { token, utente: daRiga(riga) };
}

export async function utenteDaToken(db: Db, token: string | undefined): Promise<Utente | null> {
  if (!token) return null;
  const riga = await db.get<RigaUtente>(
    `SELECT u.* FROM sessioni s JOIN utenti u ON u.id = s.utente_id
     WHERE s.token_hash = ? AND s.scade_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AND u.attivo = 1`,
    [await hashToken(token)],
  );
  return riga ? daRiga(riga) : null;
}

export async function logout(db: Db, token: string): Promise<void> {
  await db.run('DELETE FROM sessioni WHERE token_hash = ?', [await hashToken(token)]);
}

export function richiediRuolo(utente: Utente | null, ...ruoli: Ruolo[]): Utente {
  if (!utente) throw nonAutorizzato();
  // L'admin può fare tutto
  if (utente.ruolo !== 'admin' && !ruoli.includes(utente.ruolo)) throw vietato();
  return utente;
}
