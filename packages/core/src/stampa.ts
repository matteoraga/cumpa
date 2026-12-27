/**
 * Stampanti e coda delle comande. Le comande nascono con l'ordine, nella
 * stessa transazione; un processo di stampa (sul Raspberry Pi della festa)
 * le prende dalla coda, le stampa e le segna come fatte.
 */
import type { Db, Statement } from './db.ts';
import { conflitto, nonTrovato, richiesta } from './errori.ts';
import { comanda, paginaProva, type DatiComanda } from './escpos.ts';

export interface Stampante {
  id: string;
  nome: string;
  indirizzo: string;
  colonne: number;
  taglio: boolean;
  predefinita: boolean;
  attiva: boolean;
  ultimoErrore: string | null;
  ultimaStampaAt: string | null;
}

interface RigaStampante {
  id: string;
  nome: string;
  indirizzo: string;
  colonne: number;
  taglio: number;
  predefinita: number;
  attiva: number;
  ultimo_errore: string | null;
  ultima_stampa_at: string | null;
}

const stampante = (r: RigaStampante): Stampante => ({
  id: r.id,
  nome: r.nome,
  indirizzo: r.indirizzo,
  colonne: r.colonne,
  taglio: r.taglio === 1,
  predefinita: r.predefinita === 1,
  attiva: r.attiva === 1,
  ultimoErrore: r.ultimo_errore,
  ultimaStampaAt: r.ultima_stampa_at,
});

const ORA_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** Indirizzi privati IPv4: la cassa parla solo con stampanti della rete locale. */
function ipPrivato(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = p as [number, number, number, number];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Indirizzi ammessi: "usb" (la prima stampante USB), "/dev/usb/lpN" o
 * "/dev/lpN", un IP della rete locale con porta facoltativa (di solito 9100),
 * oppure "prova" (salva i fogli su disco invece di stamparli).
 */
export function normalizzaIndirizzo(valore: unknown): string {
  const v = typeof valore === 'string' ? valore.trim().toLowerCase() : '';
  if (v === 'usb' || v === 'prova') return v;
  if (/^\/dev\/(usb\/)?lp\d{1,2}$/.test(v)) return v;
  const rete = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(v);
  if (rete && ipPrivato(rete[1]!)) {
    const porta = Number(rete[2] ?? 9100);
    if (porta >= 1 && porta <= 65535) return `${rete[1]}:${porta}`;
  }
  throw richiesta(
    'indirizzo_non_valido',
    'Indirizzo: "usb", "/dev/usb/lp0", un IP della rete locale come 192.168.1.50:9100, oppure "prova"',
  );
}

function nomeStampante(valore: unknown): string {
  const t = typeof valore === 'string' ? valore.trim() : '';
  if (!t || t.length > 30) throw richiesta('nome_non_valido', 'Nome della stampante: da 1 a 30 caratteri');
  return t;
}

function colonne(valore: unknown): number {
  if (!Number.isInteger(valore) || (valore as number) < 24 || (valore as number) > 64) {
    throw richiesta('colonne_non_valide', 'Caratteri per riga tra 24 e 64 (32 per 58 mm, 48 per 80 mm)');
  }
  return valore as number;
}

export async function elencoStampanti(db: Db): Promise<Stampante[]> {
  return (await db.all<RigaStampante>('SELECT * FROM stampanti ORDER BY nome')).map(stampante);
}

/** Toglie il segno di predefinita alle altre, così l'indice unico non scatta. */
const togliPredefinita = (tranne: string): Statement => ({ sql: 'UPDATE stampanti SET predefinita = 0 WHERE predefinita = 1 AND id <> ?', params: [tranne] });

export async function creaStampante(
  db: Db,
  dati: { nome: unknown; indirizzo: unknown; colonne?: unknown; taglio?: unknown; predefinita?: unknown },
): Promise<Stampante> {
  const nome = nomeStampante(dati.nome);
  if (await db.get('SELECT id FROM stampanti WHERE nome = ?', [nome])) throw conflitto('stampante_esistente', 'Esiste già una stampante con questo nome');
  const riga: RigaStampante = {
    id: crypto.randomUUID(),
    nome,
    indirizzo: normalizzaIndirizzo(dati.indirizzo),
    colonne: dati.colonne === undefined ? 32 : colonne(dati.colonne),
    taglio: dati.taglio === false ? 0 : 1,
    // La prima stampante diventa predefinita, così le comande escono subito
    predefinita: dati.predefinita || !(await db.get('SELECT id FROM stampanti WHERE predefinita = 1')) ? 1 : 0,
    attiva: 1,
    ultimo_errore: null,
    ultima_stampa_at: null,
  };
  const istruzioni: Statement[] = riga.predefinita ? [togliPredefinita(riga.id)] : [];
  istruzioni.push({
    sql: 'INSERT INTO stampanti (id, nome, indirizzo, colonne, taglio, predefinita) VALUES (?, ?, ?, ?, ?, ?)',
    params: [riga.id, riga.nome, riga.indirizzo, riga.colonne, riga.taglio, riga.predefinita],
  });
  await db.batch(istruzioni);
  return stampante(riga);
}

export async function aggiornaStampante(
  db: Db,
  id: string,
  dati: { nome?: unknown; indirizzo?: unknown; colonne?: unknown; taglio?: unknown; predefinita?: unknown; attiva?: unknown },
): Promise<Stampante> {
  const r = await db.get<RigaStampante>('SELECT * FROM stampanti WHERE id = ?', [id]);
  if (!r) throw nonTrovato('stampante_non_trovata');
  const nome = dati.nome !== undefined ? nomeStampante(dati.nome) : r.nome;
  if (nome !== r.nome && (await db.get('SELECT id FROM stampanti WHERE nome = ? AND id <> ?', [nome, id]))) {
    throw conflitto('stampante_esistente', 'Esiste già una stampante con questo nome');
  }
  const nuova: RigaStampante = {
    ...r,
    nome,
    indirizzo: dati.indirizzo !== undefined ? normalizzaIndirizzo(dati.indirizzo) : r.indirizzo,
    colonne: dati.colonne !== undefined ? colonne(dati.colonne) : r.colonne,
    taglio: dati.taglio !== undefined ? (dati.taglio ? 1 : 0) : r.taglio,
    predefinita: dati.predefinita !== undefined ? (dati.predefinita ? 1 : 0) : r.predefinita,
    attiva: dati.attiva !== undefined ? (dati.attiva ? 1 : 0) : r.attiva,
  };
  // Cambiando indirizzo l'errore vecchio non vale più
  if (nuova.indirizzo !== r.indirizzo) nuova.ultimo_errore = null;
  const istruzioni: Statement[] = nuova.predefinita && !r.predefinita ? [togliPredefinita(id)] : [];
  istruzioni.push({
    sql: 'UPDATE stampanti SET nome = ?, indirizzo = ?, colonne = ?, taglio = ?, predefinita = ?, attiva = ?, ultimo_errore = ? WHERE id = ?',
    params: [nuova.nome, nuova.indirizzo, nuova.colonne, nuova.taglio, nuova.predefinita, nuova.attiva, nuova.ultimo_errore, id],
  });
  await db.batch(istruzioni);
  return stampante(nuova);
}

/**
 * Su quale stampante esce ogni categoria: la sua, se attiva, altrimenti la
 * predefinita. Una categoria senza stampante non stampa.
 */
export async function stampantiPerCategoria(db: Db, categorie: string[]): Promise<Map<string, string | null>> {
  if (categorie.length === 0) return new Map();
  const righe = await db.all<{ id: string; stampante: string | null }>(
    `SELECT c.id,
            COALESCE(s.id, (SELECT id FROM stampanti WHERE predefinita = 1 AND attiva = 1)) AS stampante
     FROM categorie c LEFT JOIN stampanti s ON s.id = c.stampante_id AND s.attiva = 1
     WHERE c.id IN (${categorie.map(() => '?').join(', ')})`,
    categorie,
  );
  return new Map(righe.map((r) => [r.id, r.stampante]));
}

/** Istruzioni che mettono in coda una comanda per ogni stampante dell'ordine. */
export function accodaComande(ordineId: string, stampanti: Iterable<string>): Statement[] {
  return [...new Set(stampanti)].map((s) => ({
    sql: 'INSERT INTO stampe (id, ordine_id, stampante_id) VALUES (?, ?, ?)',
    params: [crypto.randomUUID(), ordineId, s],
  }));
}

/** Rimette in coda le comande di un ordine, sulle stampanti dove erano uscite. */
export async function ristampaOrdine(db: Db, ordineId: string): Promise<number> {
  if (!(await db.get('SELECT id FROM ordini WHERE id = ?', [ordineId]))) throw nonTrovato('ordine_non_trovato');
  const stampanti = await db.all<{ stampante_id: string }>(
    `SELECT DISTINCT r.stampante_id FROM ordine_righe r JOIN stampanti s ON s.id = r.stampante_id
     WHERE r.ordine_id = ? AND s.attiva = 1`,
    [ordineId],
  );
  if (stampanti.length === 0) throw conflitto('nessuna_stampante', 'Nessuna stampante attiva per questo ordine');
  // Una comanda già in coda per la stessa stampante non si duplica
  await db.batch(
    stampanti.map((s) => ({
      sql: `INSERT INTO stampe (id, ordine_id, stampante_id)
            SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM stampe WHERE ordine_id = ? AND stampante_id = ? AND stato = 'attesa')`,
      params: [crypto.randomUUID(), ordineId, s.stampante_id, ordineId, s.stampante_id],
    })),
  );
  return stampanti.length;
}

export async function accodaProva(db: Db, stampanteId: string): Promise<void> {
  if (!(await db.get('SELECT id FROM stampanti WHERE id = ?', [stampanteId]))) throw nonTrovato('stampante_non_trovata');
  await db.run("INSERT INTO stampe (id, stampante_id, tipo) VALUES (?, ?, 'prova')", [crypto.randomUUID(), stampanteId]);
}

export type StatoStampa = 'nessuna' | 'attesa' | 'fatta' | 'errore';

/** Stato di stampa di più ordini: errore se una comanda non esce, attesa se è in coda. */
export async function statiStampa(db: Db, ordini: string[]): Promise<Map<string, StatoStampa>> {
  if (ordini.length === 0) return new Map();
  const righe = await db.all<{ ordine_id: string; attesa: number; errori: number; fatte: number }>(
    `SELECT ordine_id,
            SUM(stato = 'attesa' AND errore IS NULL) AS attesa,
            SUM(stato = 'attesa' AND errore IS NOT NULL) AS errori,
            SUM(stato = 'fatta') AS fatte
     FROM stampe WHERE ordine_id IN (${ordini.map(() => '?').join(', ')}) GROUP BY ordine_id`,
    ordini,
  );
  return new Map(righe.map((r) => [r.ordine_id, r.errori ? 'errore' : r.attesa ? 'attesa' : r.fatte ? 'fatta' : 'nessuna']));
}

// ── Processo di stampa ──────────────────────────────────────────────────

export interface LavoroStampa {
  id: string;
  stampante: Stampante;
  tentativi: number;
  /** I byte ESC/POS da mandare alla stampante */
  dati: Uint8Array;
  /** Per i messaggi: "ordine 12" o "prova" */
  descrizione: string;
}

/**
 * Comande pronte da stampare, dalla più vecchia. Le comande di ordini
 * annullati prima della stampa non escono più.
 */
export async function prossimeStampe(db: Db, opzioni: { fusoOrario: string; limite?: number }): Promise<LavoroStampa[]> {
  await db.run(
    `UPDATE stampe SET stato = 'fatta', errore = 'ordine annullato', fatta_at = ${ORA_SQL}
     WHERE stato = 'attesa' AND ordine_id IN (SELECT id FROM ordini WHERE stato = 'annullato')`,
  );
  const lavori = await db.all<RigaStampante & { stampa_id: string; ordine_id: string | null; tipo: 'comanda' | 'prova'; tentativi: number }>(
    `SELECT s.*, l.id AS stampa_id, l.ordine_id, l.tipo, l.tentativi
     FROM stampe l JOIN stampanti s ON s.id = l.stampante_id
     WHERE l.stato = 'attesa' AND s.attiva = 1 AND l.prossimo_tentativo_at <= ${ORA_SQL}
     ORDER BY l.creata_at LIMIT ?`,
    [opzioni.limite ?? 20],
  );
  const risultato: LavoroStampa[] = [];
  for (const l of lavori) {
    const s = stampante(l);
    const formato = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString('it-IT', { timeZone: opzioni.fusoOrario, ...o });
    if (l.tipo === 'prova' || !l.ordine_id) {
      const ora = new Date().toISOString();
      risultato.push({ id: l.stampa_id, stampante: s, tentativi: l.tentativi, descrizione: 'prova', dati: paginaProva(s.nome, s.colonne, formato(ora, { dateStyle: 'short', timeStyle: 'short' })) });
      continue;
    }
    const dati = await datiComanda(db, l.ordine_id, s, formato);
    if (dati) risultato.push({ id: l.stampa_id, stampante: s, tentativi: l.tentativi, descrizione: `ordine ${dati.numero}`, dati: comanda(dati, s.colonne) });
    else await segnaStampata(db, l.stampa_id); // nessuna riga per questa stampante: niente da stampare
  }
  return risultato;
}

async function datiComanda(
  db: Db,
  ordineId: string,
  s: Stampante,
  formato: (iso: string, o: Intl.DateTimeFormatOptions) => string,
): Promise<DatiComanda | null> {
  const o = await db.get<{ numero: number; totale_cent: number; metodo: string; creato_at: string; tavolo: string | null; evento: string; data: string }>(
    `SELECT o.numero, o.tavolo, o.totale_cent, o.metodo, COALESCE(o.pagato_at, o.creato_at) AS creato_at, e.nome AS evento, e.data
     FROM ordini o JOIN eventi e ON e.id = o.evento_id WHERE o.id = ?`,
    [ordineId],
  );
  if (!o) return null;
  const righe = await db.all<{ nome: string; quantita: number; importo: number }>(
    `SELECT nome, SUM(quantita) AS quantita, SUM(quantita * prezzo_cent) AS importo
     FROM ordine_righe WHERE ordine_id = ? AND stampante_id = ?
     GROUP BY nome, prezzo_cent ORDER BY MIN(categoria), nome`,
    [ordineId, s.id],
  );
  if (righe.length === 0) return null;
  const stampanti = await db.all<{ id: string }>(
    `SELECT DISTINCT s.id, s.nome FROM ordine_righe r JOIN stampanti s ON s.id = r.stampante_id
     WHERE r.ordine_id = ? ORDER BY s.nome`,
    [ordineId],
  );
  const precedenti = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM stampe WHERE ordine_id = ? AND stampante_id = ? AND stato = 'fatta'", [ordineId, s.id]);
  return {
    evento: o.evento,
    data: new Date(`${o.data}T12:00:00Z`).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
    ora: formato(o.creato_at, { hour: '2-digit', minute: '2-digit' }),
    numero: o.numero,
    tavolo: o.tavolo,
    destinazione: s.nome,
    indice: stampanti.findIndex((x) => x.id === s.id) + 1,
    fogli: stampanti.length,
    righe: righe.map((r) => ({ nome: r.nome, quantita: r.quantita, importoCent: r.importo })),
    totaleCent: o.totale_cent,
    metodo: o.metodo,
    ristampa: (precedenti?.n ?? 0) > 0,
  };
}

export async function segnaStampata(db: Db, stampaId: string): Promise<void> {
  await db.batch([
    { sql: `UPDATE stampe SET stato = 'fatta', errore = NULL, fatta_at = ${ORA_SQL} WHERE id = ?`, params: [stampaId] },
    {
      sql: `UPDATE stampanti SET ultimo_errore = NULL, ultima_stampa_at = ${ORA_SQL}
            WHERE id = (SELECT stampante_id FROM stampe WHERE id = ?)`,
      params: [stampaId],
    },
  ]);
}

/** Errore di stampa: si riprova dopo 5, 10, 20, 40 secondi, poi ogni minuto. */
export async function segnaErroreStampa(db: Db, stampaId: string, messaggio: string): Promise<void> {
  const r = await db.get<{ tentativi: number }>('SELECT tentativi FROM stampe WHERE id = ?', [stampaId]);
  const attesa = Math.min(5 * 2 ** (r?.tentativi ?? 0), 60);
  const testo = messaggio.slice(0, 200);
  await db.batch([
    {
      sql: `UPDATE stampe SET tentativi = tentativi + 1, errore = ?,
              prossimo_tentativo_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?) WHERE id = ?`,
      params: [testo, `+${attesa} seconds`, stampaId],
    },
    { sql: 'UPDATE stampanti SET ultimo_errore = ? WHERE id = (SELECT stampante_id FROM stampe WHERE id = ?)', params: [testo, stampaId] },
  ]);
}

/** Toglie dalla coda le comande ancora in attesa di una stampante (es. carta finita, si è ristampato a mano). */
export async function svuotaCoda(db: Db, stampanteId: string): Promise<number> {
  const r = await db.run(
    `UPDATE stampe SET stato = 'fatta', errore = 'tolta dalla coda', fatta_at = ${ORA_SQL} WHERE stampante_id = ? AND stato = 'attesa'`,
    [stampanteId],
  );
  return r.changes;
}

export async function contaInCoda(db: Db): Promise<Map<string, number>> {
  const righe = await db.all<{ stampante_id: string; n: number }>("SELECT stampante_id, COUNT(*) AS n FROM stampe WHERE stato = 'attesa' GROUP BY stampante_id");
  return new Map(righe.map((r) => [r.stampante_id, r.n]));
}
