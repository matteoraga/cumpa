/**
 * Biglietto digitale e tabellone: quello che il cliente vede senza login.
 * Mostrano solo ciò che serve a ritirare l'ordine, mai dati di altri.
 */
import type { Db } from './db.ts';
import { nonTrovato } from './errori.ts';
import { eventoAttivo } from './menu.ts';
import { scadiOrdini } from './ordini.ts';

/** 128 bit casuali in base64url: è la "chiave" del biglietto. */
export function nuovoToken(): string {
  const byte = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...byte)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export type StatoBiglietto = 'da_pagare' | 'in_preparazione' | 'pronto' | 'consegnato' | 'annullato' | 'scaduto';

export interface Biglietto {
  evento: string;
  numero: number | null;
  /** Solo finché è da pagare: il codice da dire alla cassa */
  codice: string | null;
  /** Da pagare solo online: la cassa non lo incassa */
  soloOnline: boolean;
  stato: StatoBiglietto;
  totaleCent: number;
  scadeAt: string | null;
  /** Pezzi della cucina pronti su quelli totali */
  pezziPronti: number;
  pezziTotali: number;
  righe: { nome: string; quantita: number }[];
}

interface RigaOrdine {
  id: string;
  numero: number | null;
  codice: string | null;
  pagamento: 'da_pagare' | 'pagato';
  stato: 'attivo' | 'consegnato' | 'annullato';
  annullato_motivo: string | null;
  totale_cent: number;
  scade_at: string | null;
  evento: string;
}

/**
 * Pronto quando tutti i pezzi della cucina sono pronti; un ordine senza
 * cucina (solo bevande, per esempio) è pronto appena pagato.
 */
function statoDi(o: RigaOrdine, pronti: number, totali: number): StatoBiglietto {
  if (o.stato === 'annullato') return o.annullato_motivo === 'scaduto' ? 'scaduto' : 'annullato';
  if (o.stato === 'consegnato') return 'consegnato';
  if (o.pagamento === 'da_pagare') return 'da_pagare';
  return pronti === totali ? 'pronto' : 'in_preparazione';
}

export async function biglietto(db: Db, token: string): Promise<Biglietto> {
  // Un token malformato non arriva nemmeno al database
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) throw nonTrovato('biglietto_non_trovato', 'Biglietto non trovato');
  await scadiOrdini(db);
  const o = await db.get<RigaOrdine>(
    `SELECT o.id, o.numero, o.codice, o.pagamento, o.stato, o.annullato_motivo, o.totale_cent, o.scade_at, e.nome AS evento
     FROM ordini o JOIN eventi e ON e.id = o.evento_id WHERE o.token = ?`,
    [token],
  );
  if (!o) throw nonTrovato('biglietto_non_trovato', 'Biglietto non trovato');
  const cucina = await db.get<{ totali: number; pronti: number }>(
    "SELECT COUNT(*) AS totali, COALESCE(SUM(stato_cucina = 'pronto'), 0) AS pronti FROM ordine_righe WHERE ordine_id = ? AND in_cucina = 1",
    [o.id],
  );
  const righe = await db.all<{ nome: string; quantita: number }>(
    'SELECT nome, SUM(quantita) AS quantita FROM ordine_righe WHERE ordine_id = ? GROUP BY nome ORDER BY MIN(categoria), nome',
    [o.id],
  );
  const totali = cucina?.totali ?? 0;
  const pronti = cucina?.pronti ?? 0;
  const stato = statoDi(o, pronti, totali);
  return {
    evento: o.evento,
    numero: o.numero,
    codice: stato === 'da_pagare' ? o.codice : null,
    soloOnline: stato === 'da_pagare' && o.codice === null,
    stato,
    totaleCent: o.totale_cent,
    scadeAt: stato === 'da_pagare' ? o.scade_at : null,
    pezziPronti: pronti,
    pezziTotali: totali,
    righe: righe.map((r) => ({ nome: r.nome, quantita: r.quantita })),
  };
}

export interface Tabellone {
  evento: string | null;
  inPreparazione: number[];
  /** Dal più recente */
  pronti: number[];
}

/**
 * I numeri per il televisore: chi aspetta e chi può ritirare. Solo ordini
 * con la cucina, pagati e non ancora consegnati.
 */
export async function tabellone(db: Db, maxPronti = 12): Promise<Tabellone> {
  const evento = await eventoAttivo(db);
  if (!evento) return { evento: null, inPreparazione: [], pronti: [] };
  const righe = await db.all<{ numero: number; totali: number; pronti: number; pronto_at: string | null }>(
    `SELECT o.numero, COUNT(*) AS totali, SUM(r.stato_cucina = 'pronto') AS pronti, MAX(r.pronto_at) AS pronto_at
     FROM ordini o JOIN ordine_righe r ON r.ordine_id = o.id AND r.in_cucina = 1
     WHERE o.evento_id = ? AND o.stato = 'attivo' AND o.pagamento = 'pagato'
     GROUP BY o.id ORDER BY o.numero`,
    [evento.id],
  );
  return {
    evento: evento.nome,
    inPreparazione: righe.filter((r) => r.pronti < r.totali).map((r) => r.numero),
    pronti: righe
      .filter((r) => r.pronti === r.totali)
      .sort((a, b) => (b.pronto_at ?? '').localeCompare(a.pronto_at ?? ''))
      .slice(0, maxPronti)
      .map((r) => r.numero),
  };
}
