import type { Db, Statement } from './db.ts';
import { conflitto, nonTrovato, richiesta, vietato } from './errori.ts';
import { eventoAttivo } from './menu.ts';
import { accodaComande, stampantiPerCategoria, statiStampa, type StatoStampa } from './stampa.ts';
import type { Utente } from './utenti.ts';

export type Metodo = 'contanti' | 'satispay' | 'carta' | 'paypal';
export type StatoOrdine = 'attivo' | 'consegnato' | 'annullato';
export type StatoCucina = 'arrivo' | 'preparazione' | 'pronto';

/**
 * Metodi accettati oggi. I pagamenti digitali entrano solo quando il loro
 * adattatore verifica presso il gateway importo e stato del pagamento:
 * la cassa non deve mai fidarsi di un "pagato" dichiarato dal tablet.
 */
export const METODI_ATTIVI: readonly Metodo[] = ['contanti'];

const MAX_RIGHE = 100;
const MAX_QUANTITA = 50;

export interface RigaRichiesta {
  prodottoId: string;
  quantita: number;
}

export interface OrdineCreato {
  id: string;
  numero: number;
  totaleCent: number;
}

interface ProdottoPerOrdine {
  id: string;
  nome: string;
  prezzo_cent: number;
  attivo: number;
  esaurito: number;
  categoria_id: string;
  categoria_nome: string;
  categoria_attiva: number;
  in_cucina: number;
}

/** Valida e unisce le righe dello stesso prodotto. */
export function normalizzaRighe(righe: unknown): RigaRichiesta[] {
  if (!Array.isArray(righe) || righe.length === 0) throw richiesta('ordine_vuoto', "L'ordine è vuoto");
  if (righe.length > MAX_RIGHE) throw richiesta('troppe_righe');
  const perProdotto = new Map<string, number>();
  for (const r of righe as Record<string, unknown>[]) {
    const id = typeof r?.prodottoId === 'string' ? r.prodottoId : '';
    const q = r?.quantita;
    if (!id || !Number.isInteger(q) || (q as number) <= 0) throw richiesta('riga_non_valida');
    perProdotto.set(id, (perProdotto.get(id) ?? 0) + (q as number));
  }
  const unite = [...perProdotto].map(([prodottoId, quantita]) => ({ prodottoId, quantita }));
  if (unite.some((r) => r.quantita > MAX_QUANTITA)) throw richiesta('quantita_eccessiva', `Massimo ${MAX_QUANTITA} pezzi per prodotto`);
  return unite;
}

export async function creaOrdine(
  db: Db,
  utente: Utente,
  dati: { righe: unknown; metodo: unknown; note?: unknown },
): Promise<OrdineCreato> {
  const metodo = dati.metodo as Metodo;
  if (!METODI_ATTIVI.includes(metodo)) throw richiesta('metodo_non_disponibile', 'Metodo di pagamento non disponibile');
  const righe = normalizzaRighe(dati.righe);
  const note = typeof dati.note === 'string' && dati.note.trim() ? dati.note.trim().slice(0, 255) : null;

  const evento = await eventoAttivo(db);
  if (!evento) throw conflitto('nessun_evento_attivo', 'Nessun evento attivo: attivalo dal pannello');

  const ids = righe.map((r) => r.prodottoId);
  const prodotti = new Map(
    (
      await db.all<ProdottoPerOrdine>(
        `SELECT p.id, p.nome, p.prezzo_cent, p.attivo, p.esaurito,
                c.id AS categoria_id, c.nome AS categoria_nome, c.attiva AS categoria_attiva,
                c.in_cucina
         FROM prodotti p JOIN categorie c ON c.id = p.categoria_id
         WHERE p.id IN (${ids.map(() => '?').join(', ')})`,
        ids,
      )
    ).map((p) => [p.id, p]),
  );

  let totaleCent = 0;
  for (const r of righe) {
    const p = prodotti.get(r.prodottoId);
    if (!p) throw richiesta('prodotto_non_trovato', 'Prodotto non trovato');
    if (p.attivo !== 1 || p.categoria_attiva !== 1) throw conflitto('prodotto_non_disponibile', `${p.nome} non è più disponibile`);
    if (p.esaurito === 1) throw conflitto('prodotto_esaurito', `${p.nome} è esaurito`);
    if (utente.ruolo === 'cassa' && utente.categorieCassa && !utente.categorieCassa.includes(p.categoria_id)) {
      throw vietato(`Questa cassa non può vendere ${p.nome}`);
    }
    totaleCent += p.prezzo_cent * r.quantita;
  }

  const stampanti = await stampantiPerCategoria(db, [...new Set([...prodotti.values()].map((p) => p.categoria_id))]);
  const ordineId = crypto.randomUUID();
  // Il numero si calcola nella stessa istruzione dell'inserimento: SQLite scrive
  // una transazione alla volta, quindi due casse non ottengono mai lo stesso numero.
  const istruzioni: Statement[] = [
    {
      sql: `INSERT INTO ordini (id, evento_id, numero, totale_cent, metodo, cassa_utente_id, note)
            SELECT ?, ?, COALESCE(MAX(numero), 0) + 1, ?, ?, ?, ? FROM ordini WHERE evento_id = ?
            RETURNING numero`,
      params: [ordineId, evento.id, totaleCent, metodo, utente.id, note, evento.id],
    },
  ];
  const inserisciRiga = `INSERT INTO ordine_righe
    (id, ordine_id, prodotto_id, nome, categoria, in_cucina, stampante_id, prezzo_cent, quantita, stato_cucina)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  for (const r of righe) {
    const p = prodotti.get(r.prodottoId)!;
    const base = [p.id, p.nome, p.categoria_nome, p.in_cucina, stampanti.get(p.categoria_id) ?? null, p.prezzo_cent];
    if (p.in_cucina === 1) {
      // In cucina si lavora un pezzo alla volta: una riga per pezzo
      for (let i = 0; i < r.quantita; i++) {
        istruzioni.push({ sql: inserisciRiga, params: [crypto.randomUUID(), ordineId, ...base, 1, 'arrivo'] });
      }
    } else {
      istruzioni.push({ sql: inserisciRiga, params: [crypto.randomUUID(), ordineId, ...base, r.quantita, null] });
    }
  }

  // Pagato alla cassa: la comanda va in coda insieme all'ordine, nella stessa transazione
  istruzioni.push(...accodaComande(ordineId, [...stampanti.values()].filter((x): x is string => x !== null)));

  const risultati = await db.batch(istruzioni);
  const numero = Number(risultati[0]?.[0]?.numero);
  return { id: ordineId, numero, totaleCent };
}

export interface OrdineDettaglio {
  id: string;
  numero: number;
  totaleCent: number;
  metodo: Metodo;
  stato: StatoOrdine;
  creatoAt: string;
  stampa: StatoStampa;
  righe: { nome: string; categoria: string; quantita: number; prezzoCent: number; statoCucina: StatoCucina | null }[];
}

export async function ultimiOrdini(db: Db, limite = 20): Promise<OrdineDettaglio[]> {
  const evento = await eventoAttivo(db);
  if (!evento) return [];
  const ordini = await db.all<{ id: string; numero: number; totale_cent: number; metodo: Metodo; stato: StatoOrdine; creato_at: string }>(
    'SELECT id, numero, totale_cent, metodo, stato, creato_at FROM ordini WHERE evento_id = ? ORDER BY numero DESC LIMIT ?',
    [evento.id, Math.min(Math.max(limite, 1), 100)],
  );
  if (ordini.length === 0) return [];
  const righe = await db.all<{ ordine_id: string; nome: string; categoria: string; quantita: number; prezzo_cent: number; stato_cucina: StatoCucina | null }>(
    `SELECT ordine_id, nome, categoria, quantita, prezzo_cent, stato_cucina FROM ordine_righe
     WHERE ordine_id IN (${ordini.map(() => '?').join(', ')})`,
    ordini.map((o) => o.id),
  );
  const stampe = await statiStampa(db, ordini.map((o) => o.id));
  return ordini.map((o) => ({
    id: o.id,
    stampa: stampe.get(o.id) ?? 'nessuna',
    numero: o.numero,
    totaleCent: o.totale_cent,
    metodo: o.metodo,
    stato: o.stato,
    creatoAt: o.creato_at,
    righe: righe
      .filter((r) => r.ordine_id === o.id)
      .map((r) => ({ nome: r.nome, categoria: r.categoria, quantita: r.quantita, prezzoCent: r.prezzo_cent, statoCucina: r.stato_cucina })),
  }));
}

/** Annulla un ordine attivo, se la cucina non ha ancora iniziato a prepararlo. */
export async function annullaOrdine(db: Db, ordineId: string): Promise<void> {
  const ordine = await db.get<{ stato: StatoOrdine }>('SELECT stato FROM ordini WHERE id = ?', [ordineId]);
  if (!ordine) throw nonTrovato('ordine_non_trovato');
  if (ordine.stato !== 'attivo') throw conflitto('ordine_non_annullabile', 'Ordine già consegnato o annullato');
  const iniziato = await db.get(
    "SELECT 1 FROM ordine_righe WHERE ordine_id = ? AND stato_cucina IN ('preparazione', 'pronto') LIMIT 1",
    [ordineId],
  );
  if (iniziato) throw conflitto('cucina_avviata', 'La cucina ha già iniziato a preparare questo ordine');
  // La condizione sullo stato evita di annullare un ordine cambiato nel frattempo
  const r = await db.run(
    `UPDATE ordini SET stato = 'annullato', annullato_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ? AND stato = 'attivo'
       AND NOT EXISTS (SELECT 1 FROM ordine_righe WHERE ordine_id = ? AND stato_cucina IN ('preparazione', 'pronto'))`,
    [ordineId, ordineId],
  );
  if (r.changes !== 1) throw conflitto('ordine_cambiato', "L'ordine è cambiato nel frattempo: ricarica");
}

export async function consegnaOrdine(db: Db, ordineId: string): Promise<void> {
  const r = await db.run(
    "UPDATE ordini SET stato = 'consegnato', consegnato_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stato = 'attivo'",
    [ordineId],
  );
  if (r.changes !== 1) throw conflitto('ordine_non_consegnabile', 'Ordine non trovato, già consegnato o annullato');
}

// ── Cucina ──────────────────────────────────────────────────────────────

export interface RigaCucina {
  id: string;
  ordineId: string;
  numero: number;
  nome: string;
  categoria: string;
  stato: StatoCucina;
  creatoAt: string;
}

/** Pezzi da preparare dell'evento attivo, dal più vecchio. */
export async function codaCucina(db: Db): Promise<RigaCucina[]> {
  const evento = await eventoAttivo(db);
  if (!evento) return [];
  const righe = await db.all<{ id: string; ordine_id: string; numero: number; nome: string; categoria: string; stato_cucina: StatoCucina; creato_at: string }>(
    `SELECT r.id, r.ordine_id, o.numero, r.nome, r.categoria, r.stato_cucina, o.creato_at
     FROM ordine_righe r JOIN ordini o ON o.id = r.ordine_id
     WHERE o.evento_id = ? AND o.stato = 'attivo' AND r.stato_cucina IN ('arrivo', 'preparazione')
     ORDER BY o.numero, r.nome`,
    [evento.id],
  );
  return righe.map((r) => ({
    id: r.id,
    ordineId: r.ordine_id,
    numero: r.numero,
    nome: r.nome,
    categoria: r.categoria,
    stato: r.stato_cucina,
    creatoAt: r.creato_at,
  }));
}

const PROSSIMO: Record<StatoCucina, StatoCucina | null> = { arrivo: 'preparazione', preparazione: 'pronto', pronto: null };

/** Porta un pezzo allo stato successivo (arrivo → preparazione → pronto). */
export async function avanzaRigaCucina(db: Db, rigaId: string): Promise<StatoCucina> {
  const riga = await db.get<{ stato_cucina: StatoCucina | null; stato_ordine: StatoOrdine }>(
    'SELECT r.stato_cucina, o.stato AS stato_ordine FROM ordine_righe r JOIN ordini o ON o.id = r.ordine_id WHERE r.id = ?',
    [rigaId],
  );
  if (!riga || !riga.stato_cucina) throw nonTrovato('riga_non_trovata');
  if (riga.stato_ordine !== 'attivo') throw conflitto('ordine_non_attivo', 'Ordine annullato o già consegnato');
  const prossimo = PROSSIMO[riga.stato_cucina];
  if (!prossimo) throw conflitto('gia_pronto', 'Pezzo già pronto');
  const colonna = prossimo === 'preparazione' ? 'preparazione_at' : 'pronto_at';
  const r = await db.run(
    `UPDATE ordine_righe SET stato_cucina = ?, ${colonna} = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stato_cucina = ?`,
    [prossimo, rigaId, riga.stato_cucina],
  );
  if (r.changes !== 1) throw conflitto('riga_cambiata', 'Il pezzo è cambiato nel frattempo');
  return prossimo;
}

// ── Report ──────────────────────────────────────────────────────────────

export interface ReportEvento {
  ordini: number;
  totaleCent: number;
  perMetodo: { metodo: Metodo; ordini: number; totaleCent: number }[];
  perProdotto: { nome: string; pezzi: number; totaleCent: number }[];
}

/** Incassi dell'evento, ordini annullati esclusi. */
export async function reportEvento(db: Db, eventoId: string): Promise<ReportEvento> {
  const perMetodo = await db.all<{ metodo: Metodo; ordini: number; totale_cent: number }>(
    `SELECT metodo, COUNT(*) AS ordini, SUM(totale_cent) AS totale_cent FROM ordini
     WHERE evento_id = ? AND stato <> 'annullato' GROUP BY metodo ORDER BY totale_cent DESC`,
    [eventoId],
  );
  const perProdotto = await db.all<{ nome: string; pezzi: number; totale_cent: number }>(
    `SELECT r.nome, SUM(r.quantita) AS pezzi, SUM(r.quantita * r.prezzo_cent) AS totale_cent
     FROM ordine_righe r JOIN ordini o ON o.id = r.ordine_id
     WHERE o.evento_id = ? AND o.stato <> 'annullato' GROUP BY r.nome ORDER BY totale_cent DESC`,
    [eventoId],
  );
  return {
    ordini: perMetodo.reduce((s, m) => s + m.ordini, 0),
    totaleCent: perMetodo.reduce((s, m) => s + m.totale_cent, 0),
    perMetodo: perMetodo.map((m) => ({ metodo: m.metodo, ordini: m.ordini, totaleCent: m.totale_cent })),
    perProdotto: perProdotto.map((p) => ({ nome: p.nome, pezzi: p.pezzi, totaleCent: p.totale_cent })),
  };
}
