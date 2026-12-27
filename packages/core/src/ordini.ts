import type { Db, Statement } from './db.ts';
import { ErroreCumpa, conflitto, nonTrovato, richiesta, vietato } from './errori.ts';
import { eventoAttivo } from './menu.ts';
import { nuovoToken } from './biglietto.ts';
import { accodaComande, stampantiPerCategoria, statiStampa, type StatoStampa } from './stampa.ts';
import type { Utente } from './utenti.ts';

export type Metodo = 'contanti' | 'satispay' | 'carta' | 'paypal';
export type StatoOrdine = 'attivo' | 'consegnato' | 'annullato';
export type StatoCucina = 'arrivo' | 'preparazione' | 'pronto';
export type Canale = 'cassa' | 'tavolo' | 'cliente';
export const CANALI: readonly Canale[] = ['cassa', 'tavolo', 'cliente'];

/** Minuti entro cui un ordine fatto dal telefono va pagato, poi scade. */
export const MINUTI_PER_PAGARE = 15;
const ORA = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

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
  /** Chiave del biglietto digitale (/b/<token>) */
  token: string;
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

interface OrdinePreparato {
  eventoId: string;
  totaleCent: number;
  righe: { prodotto: ProdottoPerOrdine; quantita: number }[];
  stampanti: Map<string, string | null>;
}

/** Controlla evento, prodotti e permessi e calcola il totale dal listino del server. */
async function preparaOrdine(db: Db, utente: Utente | null, righeRichieste: unknown): Promise<OrdinePreparato> {
  const richieste = normalizzaRighe(righeRichieste);
  const evento = await eventoAttivo(db);
  if (!evento) throw conflitto('nessun_evento_attivo', 'Nessun evento attivo: attivalo dal pannello');

  const ids = richieste.map((r) => r.prodottoId);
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
  const righe: OrdinePreparato['righe'] = [];
  for (const r of richieste) {
    const p = prodotti.get(r.prodottoId);
    if (!p) throw richiesta('prodotto_non_trovato', 'Prodotto non trovato');
    if (p.attivo !== 1 || p.categoria_attiva !== 1) throw conflitto('prodotto_non_disponibile', `${p.nome} non è più disponibile`);
    if (p.esaurito === 1) throw conflitto('prodotto_esaurito', `${p.nome} è esaurito`);
    if (utente?.ruolo === 'cassa' && utente.categorieCassa && !utente.categorieCassa.includes(p.categoria_id)) {
      throw vietato(`Questa cassa non può vendere ${p.nome}`);
    }
    totaleCent += p.prezzo_cent * r.quantita;
    righe.push({ prodotto: p, quantita: r.quantita });
  }
  const stampanti = await stampantiPerCategoria(db, [...new Set(righe.map((r) => r.prodotto.categoria_id))]);
  return { eventoId: evento.id, totaleCent, righe, stampanti };
}

const INSERISCI_RIGA = `INSERT INTO ordine_righe
  (id, ordine_id, prodotto_id, nome, categoria, in_cucina, stampante_id, prezzo_cent, quantita, stato_cucina)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

/** Le righe copiano nome e prezzo; in cucina si lavora un pezzo alla volta, quindi una riga per pezzo. */
function istruzioniRighe(ordineId: string, o: OrdinePreparato): Statement[] {
  const istruzioni: Statement[] = [];
  for (const { prodotto: p, quantita } of o.righe) {
    const base = [p.id, p.nome, p.categoria_nome, p.in_cucina, o.stampanti.get(p.categoria_id) ?? null, p.prezzo_cent];
    if (p.in_cucina === 1) {
      for (let i = 0; i < quantita; i++) istruzioni.push({ sql: INSERISCI_RIGA, params: [crypto.randomUUID(), ordineId, ...base, 1, 'arrivo'] });
    } else {
      istruzioni.push({ sql: INSERISCI_RIGA, params: [crypto.randomUUID(), ordineId, ...base, quantita, null] });
    }
  }
  return istruzioni;
}

/**
 * Il numero di ritiro si calcola nella stessa istruzione che lo scrive:
 * SQLite scrive una transazione alla volta, quindi due casse non ottengono
 * mai lo stesso numero.
 */
const PROSSIMO_NUMERO = 'SELECT COALESCE(MAX(numero), 0) + 1 FROM ordini WHERE evento_id = ?';

/** Ordine fatto e pagato alla cassa: va subito in cucina e in stampa. */
export async function creaOrdine(
  db: Db,
  utente: Utente,
  dati: { righe: unknown; metodo: unknown; note?: unknown },
): Promise<OrdineCreato> {
  const metodo = dati.metodo as Metodo;
  if (!METODI_ATTIVI.includes(metodo)) throw richiesta('metodo_non_disponibile', 'Metodo di pagamento non disponibile');
  const note = testoFacoltativo(dati.note, 255);
  const o = await preparaOrdine(db, utente, dati.righe);

  const ordineId = crypto.randomUUID();
  const token = nuovoToken();
  const istruzioni: Statement[] = [
    {
      sql: `INSERT INTO ordini (id, evento_id, numero, totale_cent, metodo, pagamento, canale, cassa_utente_id, incassato_da, note, pagato_at, token)
            VALUES (?, ?, (${PROSSIMO_NUMERO}), ?, ?, 'pagato', 'cassa', ?, ?, ?, ${ORA}, ?)
            RETURNING numero`,
      params: [ordineId, o.eventoId, o.eventoId, o.totaleCent, metodo, utente.id, utente.id, note, token],
    },
    ...istruzioniRighe(ordineId, o),
    // Pagato: la comanda va in coda insieme all'ordine, nella stessa transazione
    ...accodaComande(ordineId, [...o.stampanti.values()].filter((x): x is string => x !== null)),
  ];
  const risultati = await db.batch(istruzioni);
  return { id: ordineId, numero: Number(risultati[0]?.[0]?.numero), totaleCent: o.totaleCent, token };
}

// ── Ordini da pagare ────────────────────────────────────────────────────

// Senza lettere e cifre che si confondono a voce o a colpo d'occhio (0/O, 1/I/L, 2/Z, 5/S, 8/B)
const ALFABETO_CODICE = 'ACDEFGHJKMNPQRTUVWXY34679';

function nuovoCodice(): string {
  const byte = crypto.getRandomValues(new Uint8Array(5));
  return [...byte].map((b) => ALFABETO_CODICE[b % ALFABETO_CODICE.length]).join('');
}

function testoFacoltativo(valore: unknown, max: number): string | null {
  return typeof valore === 'string' && valore.trim() ? valore.trim().slice(0, max) : null;
}

export interface OrdinePrenotato {
  id: string;
  /** null per gli ordini che si pagano solo online: la cassa non li incassa */
  codice: string | null;
  token: string;
  totaleCent: number;
  scadeAt: string;
}

/**
 * Ordine da pagare: dal telefono del cliente o da un cameriere. Non ha numero,
 * non va in cucina e non stampa finché la cassa non lo incassa; se nessuno lo
 * paga entro MINUTI_PER_PAGARE scade da solo.
 */
export async function prenotaOrdine(
  db: Db,
  utente: Utente | null,
  dati: { righe: unknown; canale: unknown; tavolo?: unknown; nome?: unknown; note?: unknown; soloOnline?: boolean },
): Promise<OrdinePrenotato> {
  const canale = dati.canale as Canale;
  if (canale !== 'tavolo' && canale !== 'cliente') throw richiesta('canale_non_valido');
  const o = await preparaOrdine(db, utente, dati.righe);
  const ordineId = crypto.randomUUID();
  const scadeAt = new Date(Date.now() + MINUTI_PER_PAGARE * 60_000).toISOString();
  const token = nuovoToken();

  for (let tentativo = 0; ; tentativo++) {
    const codice = dati.soloOnline ? null : nuovoCodice();
    try {
      await db.batch([
        {
          sql: `INSERT INTO ordini (id, evento_id, totale_cent, pagamento, canale, tavolo, nome_cliente, codice, cassa_utente_id, note, scade_at, token)
                VALUES (?, ?, ?, 'da_pagare', ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            ordineId,
            o.eventoId,
            o.totaleCent,
            canale,
            testoFacoltativo(dati.tavolo, 20),
            testoFacoltativo(dati.nome, 40),
            codice,
            utente?.id ?? null,
            testoFacoltativo(dati.note, 255),
            scadeAt,
            token,
          ],
        },
        ...istruzioniRighe(ordineId, o),
      ]);
      return { id: ordineId, codice, token, totaleCent: o.totaleCent, scadeAt };
    } catch (e) {
      // Codice già usato (raro): se ne estrae un altro
      if (tentativo < 5 && /UNIQUE.*codice/i.test(String((e as Error).message))) continue;
      throw e;
    }
  }
}

/** Limiti per chi ordina dal telefono senza login: tengono a bada scherzi e abusi. */
export const MAX_PEZZI_TELEFONO = 30;
export const MAX_IN_ATTESA_TELEFONO = 60;

/**
 * Ordine fatto dal cliente sul proprio telefono: nasce da pagare e la cassa lo
 * incassa col codice. Funziona solo se l'evento ha gli ordini dal telefono
 * accesi. Finché non è pagato non occupa la cucina, e gli ordini in attesa
 * hanno un tetto: chi ne manda a raffica non può riempire la cassa.
 */
export async function ordinaDaTelefono(
  db: Db,
  dati: { righe: unknown; nome?: unknown; tavolo?: unknown; note?: unknown },
  opzioni: { onlineDisponibile?: boolean } = {},
): Promise<OrdinePrenotato> {
  const evento = await eventoAttivo(db);
  if (!evento) throw conflitto('nessun_evento_attivo', 'In questo momento non si può ordinare');
  if (!evento.ordiniTelefono) throw vietato('Gli ordini dal telefono sono chiusi: ordina alla cassa');
  const soloOnline = evento.telefonoPagamento === 'online';
  // Senza un gateway configurato l'ordine non si potrebbe mai pagare: meglio dirlo subito
  if (soloOnline && !opzioni.onlineDisponibile) throw conflitto('pagamento_online_non_configurato', 'Il pagamento online non è disponibile: ordina alla cassa');
  const pezzi = normalizzaRighe(dati.righe).reduce((s, r) => s + r.quantita, 0);
  if (pezzi > MAX_PEZZI_TELEFONO) {
    throw richiesta('ordine_troppo_grande', `Dal telefono si ordinano al massimo ${MAX_PEZZI_TELEFONO} pezzi: per di più passa alla cassa`);
  }
  await scadiOrdini(db);
  const attesa = await db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM ordini WHERE evento_id = ? AND canale = 'cliente' AND pagamento = 'da_pagare' AND stato = 'attivo'",
    [evento.id],
  );
  if ((attesa?.n ?? 0) >= MAX_IN_ATTESA_TELEFONO) {
    throw new ErroreCumpa(429, 'troppi_ordini_in_attesa', 'Ci sono troppi ordini in attesa di pagamento: riprova tra qualche minuto o ordina alla cassa');
  }
  return prenotaOrdine(db, null, { righe: dati.righe, canale: 'cliente', nome: dati.nome, tavolo: dati.tavolo, note: dati.note, soloOnline });
}

/** Quali di questi ordini aspettano ancora di essere pagati (né pagati, né annullati, né scaduti). */
export async function ancoraDaPagare(db: Db, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const righe = await db.all<{ id: string }>(
    `SELECT id FROM ordini WHERE id IN (${ids.map(() => '?').join(', ')})
       AND pagamento = 'da_pagare' AND stato = 'attivo' AND scade_at > ${ORA}`,
    ids,
  );
  return new Set(righe.map((r) => r.id));
}

/** Annulla gli ordini da pagare scaduti. Si chiama prima di leggerli o incassarli. */
export async function scadiOrdini(db: Db): Promise<number> {
  const r = await db.run(
    `UPDATE ordini SET stato = 'annullato', annullato_at = ${ORA}, annullato_motivo = 'scaduto'
     WHERE pagamento = 'da_pagare' AND stato = 'attivo' AND scade_at <= ${ORA}`,
  );
  return r.changes;
}

/**
 * Incassa un ordine da pagare: gli dà il numero di ritiro e lo manda in
 * cucina e in stampa, tutto nella stessa transazione. Se due casse lo
 * incassano insieme, solo la prima ci riesce.
 */
export async function incassaOrdine(db: Db, utente: Utente, ordineId: string, metodoRichiesto: unknown): Promise<OrdineCreato> {
  const metodo = metodoRichiesto as Metodo;
  if (!METODI_ATTIVI.includes(metodo)) throw richiesta('metodo_non_disponibile', 'Metodo di pagamento non disponibile');
  await scadiOrdini(db);
  const ordine = await db.get<{ evento_id: string; pagamento: string; stato: StatoOrdine; annullato_motivo: string | null; codice: string | null }>(
    'SELECT evento_id, pagamento, stato, annullato_motivo, codice FROM ordini WHERE id = ?',
    [ordineId],
  );
  if (!ordine) throw nonTrovato('ordine_non_trovato');
  if (ordine.pagamento === 'pagato') throw conflitto('gia_pagato', 'Ordine già pagato');
  if (ordine.codice === null) throw vietato('Questo ordine si paga solo online');
  if (ordine.stato === 'annullato') {
    throw conflitto(ordine.annullato_motivo === 'scaduto' ? 'ordine_scaduto' : 'ordine_annullato', ordine.annullato_motivo === 'scaduto' ? 'Ordine scaduto: va rifatto' : 'Ordine annullato');
  }
  const evento = await eventoAttivo(db);
  if (!evento || evento.id !== ordine.evento_id) throw conflitto('evento_chiuso', "L'evento di questo ordine non è più attivo");
  if (utente.ruolo === 'cassa' && utente.categorieCassa) {
    const vietata = await db.get<{ nome: string }>(
      `SELECT r.nome FROM ordine_righe r JOIN prodotti p ON p.id = r.prodotto_id
       WHERE r.ordine_id = ? AND p.categoria_id NOT IN (${utente.categorieCassa.map(() => '?').join(', ')}) LIMIT 1`,
      [ordineId, ...utente.categorieCassa],
    );
    if (vietata) throw vietato(`Questa cassa non può vendere ${vietata.nome}`);
  }

  const risultati = await db.batch([
    {
      sql: `UPDATE ordini SET pagamento = 'pagato', metodo = ?, numero = (${PROSSIMO_NUMERO}),
              incassato_da = ?, pagato_at = ${ORA}
            WHERE id = ? AND pagamento = 'da_pagare' AND stato = 'attivo'
            RETURNING numero, totale_cent, token`,
      params: [metodo, ordine.evento_id, utente.id, ordineId],
    },
    comandeDopoIncasso(ordineId),
  ]);
  const pagato = risultati[0]?.[0];
  if (!pagato) throw conflitto('ordine_cambiato', "L'ordine è cambiato nel frattempo: ricarica");
  return { id: ordineId, numero: Number(pagato.numero), totaleCent: Number(pagato.totale_cent), token: String(pagato.token ?? '') };
}

/** Comande solo se l'incasso nella stessa transazione è riuscito, e una volta sola. */
function comandeDopoIncasso(ordineId: string): Statement {
  return {
    sql: `INSERT INTO stampe (id, ordine_id, stampante_id)
          SELECT lower(hex(randomblob(16))), ?, stampante_id FROM (
            SELECT DISTINCT stampante_id FROM ordine_righe WHERE ordine_id = ? AND stampante_id IS NOT NULL)
          WHERE EXISTS (SELECT 1 FROM ordini WHERE id = ? AND pagamento = 'pagato')
            AND NOT EXISTS (SELECT 1 FROM stampe WHERE ordine_id = ?)`,
    params: [ordineId, ordineId, ordineId, ordineId],
  };
}

// ── Pagamento online ────────────────────────────────────────────────────

export interface OrdineDaPagareOnline {
  id: string;
  totaleCent: number;
  scadeAt: string;
  /** Id del pagamento già aperto presso il gateway, se c'è */
  pagamentoRif: string | null;
}

/** L'ordine di un biglietto, se si può ancora pagare. */
export async function ordineDaPagareOnline(db: Db, token: string): Promise<OrdineDaPagareOnline> {
  await scadiOrdini(db);
  const o = /^[A-Za-z0-9_-]{22}$/.test(token)
    ? await db.get<{ id: string; totale_cent: number; scade_at: string; pagamento_rif: string | null; pagamento: string; stato: StatoOrdine }>(
        'SELECT id, totale_cent, scade_at, pagamento_rif, pagamento, stato FROM ordini WHERE token = ?',
        [token],
      )
    : undefined;
  if (!o) throw nonTrovato('biglietto_non_trovato', 'Biglietto non trovato');
  if (o.pagamento === 'pagato') throw conflitto('gia_pagato', 'Ordine già pagato');
  if (o.stato !== 'attivo') throw conflitto('ordine_scaduto', 'Ordine scaduto: va rifatto');
  return { id: o.id, totaleCent: o.totale_cent, scadeAt: o.scade_at, pagamentoRif: o.pagamento_rif };
}

/** Lega all'ordine il pagamento aperto presso il gateway (una volta sola). */
export async function registraPagamentoOnline(db: Db, ordineId: string, rif: string): Promise<void> {
  await db.run("UPDATE ordini SET pagamento_rif = ? WHERE id = ? AND pagamento = 'da_pagare' AND pagamento_rif IS NULL", [rif, ordineId]);
  const o = await db.get<{ pagamento_rif: string | null }>('SELECT pagamento_rif FROM ordini WHERE id = ?', [ordineId]);
  if (o?.pagamento_rif !== rif) throw conflitto('pagamento_diverso', "Per quest'ordine c'è già un altro pagamento aperto");
}

/** Il pagamento online da controllare per un biglietto: solo finché l'ordine non è pagato. */
export async function pagamentoInSospeso(db: Db, filtro: { token: string } | { rif: string }): Promise<{ rif: string; ordineId: string } | null> {
  const [colonna, valore] = 'token' in filtro ? ['token', filtro.token] : ['pagamento_rif', filtro.rif];
  const o = await db.get<{ id: string; pagamento_rif: string }>(
    `SELECT id, pagamento_rif FROM ordini
     WHERE ${colonna} = ? AND pagamento = 'da_pagare' AND pagamento_rif IS NOT NULL
       AND (stato = 'attivo' OR annullato_motivo = 'scaduto')`,
    [valore],
  );
  return o ? { rif: o.pagamento_rif, ordineId: o.id } : null;
}

/**
 * Segna pagato un ordine dopo che il gateway ha confermato il pagamento.
 * Chi chiama deve aver letto stato e importo dal gateway, mai dal telefono
 * del cliente. L'importo deve essere quello dell'ordine. Se il pagamento è
 * arrivato a ordine appena scaduto, i soldi sono stati presi: l'ordine torna
 * valido. Chiamarla due volte non fa danni.
 */
export async function confermaPagamentoOnline(
  db: Db,
  dati: { rif: string; metodo: Exclude<Metodo, 'contanti'>; importoCent: number },
): Promise<OrdineCreato | null> {
  const o = await db.get<{ id: string; evento_id: string; totale_cent: number; pagamento: string; numero: number | null; token: string | null }>(
    'SELECT id, evento_id, totale_cent, pagamento, numero, token FROM ordini WHERE pagamento_rif = ?',
    [dati.rif],
  );
  if (!o) return null;
  if (o.pagamento === 'pagato') return { id: o.id, numero: Number(o.numero), totaleCent: o.totale_cent, token: o.token ?? '' };
  if (dati.importoCent !== o.totale_cent) throw conflitto('importo_diverso', "L'importo pagato non corrisponde all'ordine");
  const risultati = await db.batch([
    {
      sql: `UPDATE ordini SET pagamento = 'pagato', metodo = ?, numero = (${PROSSIMO_NUMERO}), pagato_at = ${ORA},
              stato = 'attivo', annullato_at = NULL, annullato_motivo = NULL
            WHERE id = ? AND pagamento = 'da_pagare' AND (stato = 'attivo' OR annullato_motivo = 'scaduto')
            RETURNING numero`,
      params: [dati.metodo, o.evento_id, o.id],
    },
    comandeDopoIncasso(o.id),
  ]);
  const pagato = risultati[0]?.[0];
  if (!pagato) return null;
  return { id: o.id, numero: Number(pagato.numero), totaleCent: o.totale_cent, token: o.token ?? '' };
}

/** Come è stato pagato un ordine: serve per rimborsarlo quando si annulla. */
export async function pagamentoDiOrdine(db: Db, ordineId: string): Promise<{ metodo: Metodo | null; rif: string | null; totaleCent: number } | null> {
  const o = await db.get<{ metodo: Metodo | null; pagamento_rif: string | null; totale_cent: number }>(
    'SELECT metodo, pagamento_rif, totale_cent FROM ordini WHERE id = ?',
    [ordineId],
  );
  return o ? { metodo: o.metodo, rif: o.pagamento_rif, totaleCent: o.totale_cent } : null;
}

/** Annota sull'ordine annullato com'è andato il rimborso. */
export async function segnaRimborso(db: Db, ordineId: string, riuscito: boolean): Promise<void> {
  await db.run("UPDATE ordini SET annullato_motivo = ? WHERE id = ? AND stato = 'annullato'", [riuscito ? 'rimborsato' : 'rimborso_fallito', ordineId]);
}

export interface OrdineDaPagare {
  id: string;
  codice: string;
  canale: Canale;
  tavolo: string | null;
  nome: string | null;
  totaleCent: number;
  creatoAt: string;
  scadeAt: string;
  righe: { nome: string; quantita: number; prezzoCent: number }[];
}

/** Ordini in attesa di pagamento dell'evento attivo; con un codice, solo quello. */
export async function ordiniDaPagare(db: Db, codice?: string): Promise<OrdineDaPagare[]> {
  await scadiOrdini(db);
  const evento = await eventoAttivo(db);
  if (!evento) return [];
  const filtro = codice ? 'AND codice = ?' : '';
  const ordini = await db.all<{ id: string; codice: string; canale: Canale; tavolo: string | null; nome_cliente: string | null; totale_cent: number; creato_at: string; scade_at: string }>(
    `SELECT id, codice, canale, tavolo, nome_cliente, totale_cent, creato_at, scade_at FROM ordini
     WHERE evento_id = ? AND pagamento = 'da_pagare' AND stato = 'attivo' AND codice IS NOT NULL ${filtro}
     ORDER BY creato_at LIMIT 50`,
    codice ? [evento.id, codice.trim().toUpperCase()] : [evento.id],
  );
  if (ordini.length === 0) return [];
  const righe = await db.all<{ ordine_id: string; nome: string; quantita: number; prezzo_cent: number }>(
    `SELECT ordine_id, nome, SUM(quantita) AS quantita, prezzo_cent FROM ordine_righe
     WHERE ordine_id IN (${ordini.map(() => '?').join(', ')}) GROUP BY ordine_id, nome, prezzo_cent ORDER BY MIN(categoria), nome`,
    ordini.map((o) => o.id),
  );
  return ordini.map((o) => ({
    id: o.id,
    codice: o.codice,
    canale: o.canale,
    tavolo: o.tavolo,
    nome: o.nome_cliente,
    totaleCent: o.totale_cent,
    creatoAt: o.creato_at,
    scadeAt: o.scade_at,
    righe: righe.filter((r) => r.ordine_id === o.id).map((r) => ({ nome: r.nome, quantita: r.quantita, prezzoCent: r.prezzo_cent })),
  }));
}

export interface OrdineDettaglio {
  id: string;
  numero: number;
  totaleCent: number;
  metodo: Metodo;
  stato: StatoOrdine;
  creatoAt: string;
  /** null per gli ordini fatti prima del biglietto digitale */
  token: string | null;
  stampa: StatoStampa;
  righe: { nome: string; categoria: string; quantita: number; prezzoCent: number; statoCucina: StatoCucina | null }[];
}

export async function ultimiOrdini(db: Db, limite = 20): Promise<OrdineDettaglio[]> {
  const evento = await eventoAttivo(db);
  if (!evento) return [];
  const ordini = await db.all<{ id: string; numero: number; totale_cent: number; metodo: Metodo; stato: StatoOrdine; creato_at: string; token: string | null }>(
    "SELECT id, numero, totale_cent, metodo, stato, creato_at, token FROM ordini WHERE evento_id = ? AND pagamento = 'pagato' ORDER BY numero DESC LIMIT ?",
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
    token: o.token,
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
    "UPDATE ordini SET stato = 'consegnato', consegnato_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stato = 'attivo' AND pagamento = 'pagato'",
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
     WHERE o.evento_id = ? AND o.stato = 'attivo' AND o.pagamento = 'pagato' AND r.stato_cucina IN ('arrivo', 'preparazione')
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
  const riga = await db.get<{ stato_cucina: StatoCucina | null; stato_ordine: StatoOrdine; pagamento: string }>(
    'SELECT r.stato_cucina, o.stato AS stato_ordine, o.pagamento FROM ordine_righe r JOIN ordini o ON o.id = r.ordine_id WHERE r.id = ?',
    [rigaId],
  );
  if (!riga || !riga.stato_cucina) throw nonTrovato('riga_non_trovata');
  if (riga.stato_ordine !== 'attivo' || riga.pagamento !== 'pagato') throw conflitto('ordine_non_attivo', 'Ordine annullato, già consegnato o non ancora pagato');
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
     WHERE evento_id = ? AND stato <> 'annullato' AND pagamento = 'pagato' GROUP BY metodo ORDER BY totale_cent DESC`,
    [eventoId],
  );
  const perProdotto = await db.all<{ nome: string; pezzi: number; totale_cent: number }>(
    `SELECT r.nome, SUM(r.quantita) AS pezzi, SUM(r.quantita * r.prezzo_cent) AS totale_cent
     FROM ordine_righe r JOIN ordini o ON o.id = r.ordine_id
     WHERE o.evento_id = ? AND o.stato <> 'annullato' AND o.pagamento = 'pagato' GROUP BY r.nome ORDER BY totale_cent DESC`,
    [eventoId],
  );
  return {
    ordini: perMetodo.reduce((s, m) => s + m.ordini, 0),
    totaleCent: perMetodo.reduce((s, m) => s + m.totale_cent, 0),
    perMetodo: perMetodo.map((m) => ({ metodo: m.metodo, ordini: m.ordini, totaleCent: m.totale_cent })),
    perProdotto: perProdotto.map((p) => ({ nome: p.nome, pezzi: p.pezzi, totaleCent: p.totale_cent })),
  };
}
