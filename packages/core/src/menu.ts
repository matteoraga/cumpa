import type { Db } from './db.ts';
import { conflitto, nonTrovato, richiesta } from './errori.ts';
import type { Utente } from './utenti.ts';

export interface Categoria {
  id: string;
  nome: string;
  inCucina: boolean;
  /** Stampante delle comande; null = la predefinita */
  stampanteId: string | null;
  posizione: number;
  attiva: boolean;
}

export interface Prodotto {
  id: string;
  categoriaId: string;
  nome: string;
  prezzoCent: number;
  colore: Colore;
  posizione: number;
  attivo: boolean;
  esaurito: boolean;
}

export interface Evento {
  id: string;
  nome: string;
  data: string;
  attivo: boolean;
  /** I clienti possono ordinare dal telefono (/ordina) e pagare alla cassa */
  ordiniTelefono: boolean;
  /** Dove si pagano: alla cassa col codice, o solo online prima che l'ordine valga */
  telefonoPagamento: PagamentoTelefono;
}

export type PagamentoTelefono = 'cassa' | 'online';

export const COLORI = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'cyan', 'blue', 'purple', 'pink'] as const;
export type Colore = (typeof COLORI)[number];
const eColore = (v: unknown): v is Colore => typeof v === 'string' && (COLORI as readonly string[]).includes(v);

function testo(valore: unknown, campo: string, max = 100): string {
  const t = typeof valore === 'string' ? valore.trim() : '';
  if (!t || t.length > max) throw richiesta(`${campo}_non_valido`, `Il campo ${campo} è obbligatorio (max ${max} caratteri)`);
  return t;
}

function prezzo(valore: unknown): number {
  if (!Number.isInteger(valore) || (valore as number) < 0 || (valore as number) > 1_000_000) {
    throw richiesta('prezzo_non_valido', 'Prezzo in centesimi, intero e non negativo');
  }
  return valore as number;
}

// ── Eventi ──────────────────────────────────────────────────────────────

interface RigaEvento {
  id: string;
  nome: string;
  data: string;
  attivo: number;
  ordini_telefono: number;
  telefono_pagamento: PagamentoTelefono;
}
const evento = (r: RigaEvento): Evento => ({
  id: r.id,
  nome: r.nome,
  data: r.data,
  attivo: r.attivo === 1,
  ordiniTelefono: r.ordini_telefono === 1,
  telefonoPagamento: r.telefono_pagamento,
});

export async function eventoAttivo(db: Db): Promise<Evento | null> {
  const r = await db.get<RigaEvento>('SELECT id, nome, data, attivo, ordini_telefono, telefono_pagamento FROM eventi WHERE attivo = 1');
  return r ? evento(r) : null;
}

export async function elencoEventi(db: Db): Promise<Evento[]> {
  const righe = await db.all<RigaEvento>('SELECT id, nome, data, attivo, ordini_telefono, telefono_pagamento FROM eventi ORDER BY data DESC');
  return righe.map(evento);
}

export async function creaEvento(db: Db, dati: { nome: unknown; data: unknown }): Promise<Evento> {
  const nome = testo(dati.nome, 'nome');
  const data = typeof dati.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dati.data) ? dati.data : null;
  if (!data) throw richiesta('data_non_valida', 'Data nel formato AAAA-MM-GG');
  const id = crypto.randomUUID();
  await db.run('INSERT INTO eventi (id, nome, data) VALUES (?, ?, ?)', [id, nome, data]);
  return { id, nome, data, attivo: false, ordiniTelefono: false, telefonoPagamento: 'cassa' };
}

/** Attiva un evento e disattiva l'eventuale altro, nella stessa transazione. */
export async function attivaEvento(db: Db, id: string): Promise<void> {
  const esiste = await db.get('SELECT id FROM eventi WHERE id = ?', [id]);
  if (!esiste) throw nonTrovato('evento_non_trovato');
  await db.batch([
    { sql: 'UPDATE eventi SET attivo = 0 WHERE attivo = 1 AND id <> ?', params: [id] },
    { sql: 'UPDATE eventi SET attivo = 1 WHERE id = ?', params: [id] },
  ]);
}

/** Chiude l'evento: la cassa non accetta ordini finché non se ne attiva un altro. */
export async function disattivaEvento(db: Db, id: string): Promise<void> {
  const r = await db.run('UPDATE eventi SET attivo = 0 WHERE id = ? AND attivo = 1', [id]);
  if (r.changes === 0) throw nonTrovato('evento_non_attivo', 'Evento inesistente o già chiuso');
}

/** Apre o chiude gli ordini dal telefono per un evento. */
export async function impostaOrdiniTelefono(db: Db, id: string, aperti: unknown): Promise<void> {
  if (typeof aperti !== 'boolean') throw richiesta('valore_non_valido');
  const r = await db.run('UPDATE eventi SET ordini_telefono = ? WHERE id = ?', [aperti ? 1 : 0, id]);
  if (r.changes === 0) throw nonTrovato('evento_non_trovato');
}

/** Sceglie dove si pagano gli ordini dal telefono di un evento. */
export async function impostaPagamentoTelefono(db: Db, id: string, modo: unknown): Promise<void> {
  if (modo !== 'cassa' && modo !== 'online') throw richiesta('valore_non_valido');
  const r = await db.run('UPDATE eventi SET telefono_pagamento = ? WHERE id = ?', [modo, id]);
  if (r.changes === 0) throw nonTrovato('evento_non_trovato');
}

// ── Categorie e prodotti ────────────────────────────────────────────────

interface RigaCategoria {
  id: string;
  nome: string;
  in_cucina: number;
  stampante_id: string | null;
  posizione: number;
  attiva: number;
}
interface RigaProdotto {
  id: string;
  categoria_id: string;
  nome: string;
  prezzo_cent: number;
  colore: Colore;
  posizione: number;
  attivo: number;
  esaurito: number;
}

const categoria = (r: RigaCategoria): Categoria => ({
  id: r.id,
  nome: r.nome,
  inCucina: r.in_cucina === 1,
  stampanteId: r.stampante_id,
  posizione: r.posizione,
  attiva: r.attiva === 1,
});
const prodotto = (r: RigaProdotto): Prodotto => ({
  id: r.id,
  categoriaId: r.categoria_id,
  nome: r.nome,
  prezzoCent: r.prezzo_cent,
  colore: r.colore,
  posizione: r.posizione,
  attivo: r.attivo === 1,
  esaurito: r.esaurito === 1,
});

/** null o l'id di una stampante esistente */
async function idStampante(db: Db, valore: unknown): Promise<string | null> {
  if (valore === null || valore === '' || valore === undefined) return null;
  if (typeof valore !== 'string' || !(await db.get('SELECT id FROM stampanti WHERE id = ?', [valore]))) throw nonTrovato('stampante_non_trovata');
  return valore;
}

export async function creaCategoria(
  db: Db,
  dati: { nome: unknown; inCucina?: unknown; stampanteId?: unknown },
): Promise<Categoria> {
  const nome = testo(dati.nome, 'nome', 50);
  if (await db.get('SELECT id FROM categorie WHERE nome = ?', [nome])) throw conflitto('categoria_esistente', 'Categoria già presente');
  const stampanteId = await idStampante(db, dati.stampanteId);
  const posizione = (await db.get<{ p: number }>('SELECT COALESCE(MAX(posizione), 0) + 1 AS p FROM categorie'))?.p ?? 1;
  const id = crypto.randomUUID();
  await db.run(
    'INSERT INTO categorie (id, nome, in_cucina, stampante_id, posizione) VALUES (?, ?, ?, ?, ?)',
    [id, nome, dati.inCucina ? 1 : 0, stampanteId, posizione],
  );
  return { id, nome, inCucina: Boolean(dati.inCucina), stampanteId, posizione, attiva: true };
}

export async function creaProdotto(
  db: Db,
  dati: { categoriaId: unknown; nome: unknown; prezzoCent: unknown; colore?: unknown },
): Promise<Prodotto> {
  const categoriaId = testo(dati.categoriaId, 'categoria');
  if (!(await db.get('SELECT id FROM categorie WHERE id = ?', [categoriaId]))) throw nonTrovato('categoria_non_trovata');
  const nome = testo(dati.nome, 'nome');
  const prezzoCent = prezzo(dati.prezzoCent);
  const colore: Colore = eColore(dati.colore) ? dati.colore : 'gray';
  const posizione =
    (await db.get<{ p: number }>('SELECT COALESCE(MAX(posizione), 0) + 1 AS p FROM prodotti WHERE categoria_id = ?', [categoriaId]))?.p ?? 1;
  const id = crypto.randomUUID();
  await db.run(
    'INSERT INTO prodotti (id, categoria_id, nome, prezzo_cent, colore, posizione) VALUES (?, ?, ?, ?, ?, ?)',
    [id, categoriaId, nome, prezzoCent, colore, posizione],
  );
  return { id, categoriaId, nome, prezzoCent, colore, posizione, attivo: true, esaurito: false };
}

/** Modifica parziale di un prodotto: solo i campi presenti cambiano. */
export async function aggiornaProdotto(
  db: Db,
  id: string,
  dati: { nome?: unknown; prezzoCent?: unknown; colore?: unknown; attivo?: unknown; esaurito?: unknown },
): Promise<Prodotto> {
  const r = await db.get<RigaProdotto>('SELECT * FROM prodotti WHERE id = ?', [id]);
  if (!r) throw nonTrovato('prodotto_non_trovato');
  const nuovo: RigaProdotto = {
    ...r,
    nome: dati.nome !== undefined ? testo(dati.nome, 'nome') : r.nome,
    prezzo_cent: dati.prezzoCent !== undefined ? prezzo(dati.prezzoCent) : r.prezzo_cent,
    colore: eColore(dati.colore) ? dati.colore : r.colore,
    attivo: dati.attivo !== undefined ? (dati.attivo ? 1 : 0) : r.attivo,
    esaurito: dati.esaurito !== undefined ? (dati.esaurito ? 1 : 0) : r.esaurito,
  };
  await db.run('UPDATE prodotti SET nome = ?, prezzo_cent = ?, colore = ?, attivo = ?, esaurito = ? WHERE id = ?', [
    nuovo.nome,
    nuovo.prezzo_cent,
    nuovo.colore,
    nuovo.attivo,
    nuovo.esaurito,
    id,
  ]);
  return prodotto(nuovo);
}

/** Modifica parziale di una categoria: solo i campi presenti cambiano. */
export async function aggiornaCategoria(
  db: Db,
  id: string,
  dati: { nome?: unknown; inCucina?: unknown; stampanteId?: unknown; attiva?: unknown },
): Promise<Categoria> {
  const r = await db.get<RigaCategoria>('SELECT * FROM categorie WHERE id = ?', [id]);
  if (!r) throw nonTrovato('categoria_non_trovata');
  const nome = dati.nome !== undefined ? testo(dati.nome, 'nome', 50) : r.nome;
  if (nome !== r.nome && (await db.get('SELECT id FROM categorie WHERE nome = ? AND id <> ?', [nome, id]))) {
    throw conflitto('categoria_esistente', 'Categoria già presente');
  }
  const nuova: RigaCategoria = {
    ...r,
    nome,
    in_cucina: dati.inCucina !== undefined ? (dati.inCucina ? 1 : 0) : r.in_cucina,
    stampante_id: dati.stampanteId !== undefined ? await idStampante(db, dati.stampanteId) : r.stampante_id,
    attiva: dati.attiva !== undefined ? (dati.attiva ? 1 : 0) : r.attiva,
  };
  await db.run('UPDATE categorie SET nome = ?, in_cucina = ?, stampante_id = ?, attiva = ? WHERE id = ?', [
    nuova.nome,
    nuova.in_cucina,
    nuova.stampante_id,
    nuova.attiva,
    id,
  ]);
  return categoria(nuova);
}

/** Tutto il menu, anche categorie e prodotti disattivati: serve alla gestione. */
export async function menuCompleto(db: Db): Promise<MenuCassa> {
  const categorie = (await db.all<RigaCategoria>('SELECT * FROM categorie ORDER BY posizione, nome')).map(categoria);
  const prodotti = (await db.all<RigaProdotto>('SELECT * FROM prodotti ORDER BY posizione, nome')).map(prodotto);
  return { categorie: categorie.map((c) => ({ ...c, prodotti: prodotti.filter((p) => p.categoriaId === c.id) })) };
}

export interface MenuCassa {
  categorie: (Categoria & { prodotti: Prodotto[] })[];
}

/** Il menu che una cassa vede: solo categorie e prodotti attivi, e solo quelli che può vendere. */
export async function menuCassa(db: Db, utente: Utente | null): Promise<MenuCassa> {
  const categorie = (await db.all<RigaCategoria>('SELECT * FROM categorie WHERE attiva = 1 ORDER BY posizione, nome')).map(categoria);
  const prodotti = (await db.all<RigaProdotto>('SELECT * FROM prodotti WHERE attivo = 1 ORDER BY posizione, nome')).map(prodotto);
  const consentite = utente?.ruolo === 'cassa' ? utente.categorieCassa : null;
  return {
    categorie: categorie
      .filter((c) => !consentite || consentite.includes(c.id))
      .map((c) => ({ ...c, prodotti: prodotti.filter((p) => p.categoriaId === c.id) })),
  };
}

export interface MenuPubblico {
  evento: string | null;
  /** false: evento chiuso o ordini dal telefono spenti. Il menu si vede lo stesso. */
  aperto: boolean;
  pagamento: PagamentoTelefono;
  categorie: { nome: string; prodotti: { id: string; nome: string; prezzoCent: number; esaurito: boolean }[] }[];
}

/** Il menu per il telefono del cliente: solo nomi e prezzi di ciò che è in vendita. */
export async function menuPubblico(db: Db): Promise<MenuPubblico> {
  const evento = await eventoAttivo(db);
  if (!evento) return { evento: null, aperto: false, pagamento: 'cassa', categorie: [] };
  const menu = await menuCassa(db, null);
  return {
    evento: evento.nome,
    aperto: evento.ordiniTelefono,
    pagamento: evento.telefonoPagamento,
    categorie: menu.categorie
      .filter((c) => c.prodotti.length > 0)
      .map((c) => ({ nome: c.nome, prodotti: c.prodotti.map((p) => ({ id: p.id, nome: p.nome, prezzoCent: p.prezzoCent, esaurito: p.esaurito })) })),
  };
}
