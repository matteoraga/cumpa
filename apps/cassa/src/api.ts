/** Chiamate al server. I tipi rispecchiano le risposte di @cumpa/server. */

export type Ruolo = 'admin' | 'cassa' | 'cucina';
export type Colore = 'gray' | 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'cyan' | 'blue' | 'purple' | 'pink';

export type Utente = {
  id: string;
  username: string;
  ruolo: Ruolo;
  categorieCassa?: string[] | null;};
export type UtenteGestione = Utente & {
  attivo: boolean;
  categorieCassa: string[] | null;};
export type Evento = {
  id: string;
  nome: string;
  data: string;
  attivo?: boolean;
  ordiniTelefono?: boolean;
  telefonoPagamento?: 'cassa' | 'online';
};
export type ProdottoGestione = Prodotto & {
  categoriaId: string;
  attivo: boolean;};
export type CategoriaGestione = {
  id: string;
  nome: string;
  inCucina: boolean;
  stampanteId: string | null;
  attiva: boolean;
  prodotti: ProdottoGestione[];};
export type Stampante = {
  id: string;
  nome: string;
  indirizzo: string;
  colonne: number;
  taglio: boolean;
  predefinita: boolean;
  attiva: boolean;
  ultimoErrore: string | null;
  ultimaStampaAt: string | null;
  inCoda: number;
};
export type DatiStampante = Pick<Stampante, 'nome' | 'indirizzo' | 'colonne' | 'taglio' | 'predefinita'>;
export type Report = {
  ordini: number;
  totaleCent: number;
  perMetodo: { metodo: string; ordini: number; totaleCent: number }[];
  perProdotto: { nome: string; pezzi: number; totaleCent: number }[];};
export type Stato = {
  daConfigurare: boolean;
  evento: Evento | null;
  utente: Utente | null;
  urlPubblico: string | null;
  pagamentiOnline: string[];
};
export type Prodotto = {
  id: string;
  nome: string;
  prezzoCent: number;
  colore: Colore;
  esaurito: boolean;};
export type Categoria = {
  id: string;
  nome: string;
  inCucina: boolean;
  prodotti: Prodotto[];};
export type Ordine = {
  id: string;
  numero: number;
  totaleCent: number;
  metodo: string;
  stato: 'attivo' | 'consegnato' | 'annullato';
  creatoAt: string;
  stampa: 'nessuna' | 'attesa' | 'fatta' | 'errore';
  token: string | null;
  righe: { nome: string; quantita: number; prezzoCent: number; statoCucina: string | null }[];};
export type OrdineDaPagare = {
  id: string;
  codice: string;
  canale: 'cassa' | 'tavolo' | 'cliente';
  tavolo: string | null;
  nome: string | null;
  totaleCent: number;
  creatoAt: string;
  scadeAt: string;
  righe: { nome: string; quantita: number; prezzoCent: number }[];
};
export type Biglietto = {
  evento: string;
  numero: number | null;
  codice: string | null;
  /** Da pagare solo online: niente codice per la cassa */
  soloOnline: boolean;
  /** Si può pagare adesso con Satispay */
  satispay: boolean;
  stato: 'da_pagare' | 'in_preparazione' | 'pronto' | 'consegnato' | 'annullato' | 'scaduto';
  totaleCent: number;
  scadeAt: string | null;
  pezziPronti: number;
  pezziTotali: number;
  righe: { nome: string; quantita: number }[];
};
export type MenuPubblico = {
  evento: string | null;
  aperto: boolean;
  pagamento: 'cassa' | 'online';
  categorie: { nome: string; prodotti: { id: string; nome: string; prezzoCent: number; esaurito: boolean }[] }[];
};
export type Tabellone = { evento: string | null; inPreparazione: number[]; pronti: number[] };
export type PezzoCucina = {
  id: string;
  ordineId: string;
  numero: number;
  nome: string;
  categoria: string;
  stato: 'arrivo' | 'preparazione';
  creatoAt: string;};

export class ErroreApi extends Error {
  readonly status: number;
  readonly codice: string;
  constructor(status: number, codice: string, messaggio: string) {
    super(messaggio);
    this.status = status;
    this.codice = codice;
  }
}

async function chiama<T>(percorso: string, metodo = 'GET', corpo?: unknown): Promise<T> {
  const r = await fetch(`/api${percorso}`, {
    method: metodo,
    credentials: 'same-origin',
    headers: corpo === undefined ? undefined : { 'content-type': 'application/json' },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  if (r.status === 204) return undefined as T;
  const dati = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErroreApi(r.status, dati.errore ?? 'errore', dati.messaggio ?? `Errore ${r.status}`);
  return dati as T;
}

export const api = {
  stato: () => chiama<Stato>('/stato'),
  biglietto: (token: string) => chiama<Biglietto>(`/biglietto/${encodeURIComponent(token)}`),
  tabellone: () => chiama<Tabellone>('/tabellone'),
  menuPubblico: () => chiama<MenuPubblico>('/pubblico/menu'),
  ordinaDaTelefono: (dati: { righe: { prodottoId: string; quantita: number }[]; nome?: string; tavolo?: string }) =>
    chiama<{ token: string; codice: string | null; totaleCent: number; scadeAt: string }>('/pubblico/ordini', 'POST', dati),
  pagaSatispay: (token: string) => chiama<{ url: string }>(`/pubblico/biglietto/${encodeURIComponent(token)}/satispay`, 'POST'),
  setup: (codice: string, username: string, password: string) => chiama<{ utente: Utente }>('/setup', 'POST', { codice, username, password }),
  login: (username: string, password: string) => chiama<{ utente: Utente }>('/login', 'POST', { username, password }),
  logout: () => chiama<void>('/logout', 'POST'),
  menu: () => chiama<{ categorie: Categoria[] }>('/menu'),
  creaOrdine: (righe: { prodottoId: string; quantita: number }[], metodo: string) =>
    chiama<{ id: string; numero: number; totaleCent: number; token: string }>('/ordini', 'POST', { righe, metodo }),
  daPagare: (codice?: string) => chiama<OrdineDaPagare[]>(`/ordini/da-pagare${codice ? `?codice=${encodeURIComponent(codice)}` : ''}`),
  incassa: (id: string, metodo: string) => chiama<{ id: string; numero: number; totaleCent: number; token: string }>(`/ordini/${id}/incassa`, 'POST', { metodo }),
  ultimiOrdini: () => chiama<Ordine[]>('/ordini?limite=15'),
  annulla: (id: string) => chiama<void>(`/ordini/${id}/annulla`, 'POST'),
  consegna: (id: string) => chiama<void>(`/ordini/${id}/consegna`, 'POST'),
  esaurito: (id: string, esaurito: boolean) => chiama<Prodotto>(`/prodotti/${id}`, 'PATCH', { esaurito }),
  cucina: () => chiama<PezzoCucina[]>('/cucina'),
  // Gestione (solo admin)
  eventi: () => chiama<Evento[]>('/eventi'),
  creaEvento: (nome: string, data: string) => chiama<Evento>('/eventi', 'POST', { nome, data }),
  attivaEvento: (id: string) => chiama<void>(`/eventi/${id}/attiva`, 'POST'),
  telefono: (id: string, dati: { ordiniTelefono: boolean; telefonoPagamento?: 'cassa' | 'online' }) => chiama<void>(`/eventi/${id}`, 'PATCH', dati),
  disattivaEvento: (id: string) => chiama<void>(`/eventi/${id}/disattiva`, 'POST'),
  report: (id: string) => chiama<Report>(`/eventi/${id}/report`),
  menuCompleto: () => chiama<{ categorie: CategoriaGestione[] }>('/gestione/menu'),
  creaCategoria: (dati: { nome: string; inCucina: boolean; stampanteId: string | null }) =>
    chiama<CategoriaGestione>('/categorie', 'POST', dati),
  aggiornaCategoria: (id: string, dati: Partial<Omit<CategoriaGestione, 'id' | 'prodotti'>>) =>
    chiama<CategoriaGestione>(`/categorie/${id}`, 'PATCH', dati),
  creaProdotto: (dati: { categoriaId: string; nome: string; prezzoCent: number; colore: Colore }) =>
    chiama<ProdottoGestione>('/prodotti', 'POST', dati),
  aggiornaProdotto: (id: string, dati: Partial<Pick<ProdottoGestione, 'nome' | 'prezzoCent' | 'colore' | 'attivo' | 'esaurito'>>) =>
    chiama<ProdottoGestione>(`/prodotti/${id}`, 'PATCH', dati),
  ristampa: (id: string) => chiama<{ comande: number }>(`/ordini/${id}/ristampa`, 'POST'),
  stampanti: () => chiama<Stampante[]>('/stampanti'),
  creaStampante: (dati: DatiStampante) => chiama<Stampante>('/stampanti', 'POST', dati),
  aggiornaStampante: (id: string, dati: Partial<DatiStampante & { attiva: boolean }>) => chiama<Stampante>(`/stampanti/${id}`, 'PATCH', dati),
  provaStampante: (id: string) => chiama<void>(`/stampanti/${id}/prova`, 'POST'),
  svuotaCoda: (id: string) => chiama<{ tolte: number }>(`/stampanti/${id}/svuota`, 'POST'),
  utenti: () => chiama<UtenteGestione[]>('/utenti'),
  creaUtente: (dati: { username: string; password: string; ruolo: Ruolo; categorieCassa: string[] | null }) =>
    chiama<Utente>('/utenti', 'POST', dati),
  aggiornaUtente: (id: string, dati: { ruolo?: Ruolo; attivo?: boolean; password?: string; categorieCassa?: string[] | null }) =>
    chiama<UtenteGestione>(`/utenti/${id}`, 'PATCH', dati),
  avanza: (id: string) => chiama<{ stato: string }>(`/cucina/${id}/avanza`, 'POST'),
};

const formato = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
export const COLORI: Colore[] = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'cyan', 'blue', 'purple', 'pink'];
export const NOMI_COLORI: Record<Colore, string> = {
  gray: 'Grigio', red: 'Rosso', orange: 'Arancione', yellow: 'Giallo', green: 'Verde',
  teal: 'Verde acqua', cyan: 'Azzurro', blue: 'Blu', purple: 'Viola', pink: 'Rosa',
};

/** "4,50" o "4.50" o "5" → centesimi; null se non è un importo */
export function centesimi(testo: string): number | null {
  const t = testo.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

export const euro = (cent: number) => formato.format(cent / 100);
