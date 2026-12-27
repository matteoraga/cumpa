/**
 * Comandi ESC/POS per stampanti termiche (58 e 80 mm). Solo byte: funziona
 * uguale su Node e nel browser, senza librerie.
 */

const ESC = 0x1b;
const GS = 0x1d;

// Code page 437, quella predefinita di quasi tutte le termiche economiche:
// copre le lettere accentate italiane ma non il simbolo dell'euro.
const CP437: Record<string, number> = {
  Ç: 0x80, ü: 0x81, é: 0x82, â: 0x83, ä: 0x84, à: 0x85, å: 0x86, ç: 0x87, ê: 0x88, ë: 0x89, è: 0x8a,
  ï: 0x8b, î: 0x8c, ì: 0x8d, Ä: 0x8e, Å: 0x8f, É: 0x90, æ: 0x91, Æ: 0x92, ô: 0x93, ö: 0x94, ò: 0x95,
  û: 0x96, ù: 0x97, ÿ: 0x98, Ö: 0x99, Ü: 0x9c, á: 0xa0, í: 0xa1, ó: 0xa2, ú: 0xa3, ñ: 0xa4, Ñ: 0xa5,
  '°': 0xf8,
};
const SOSTITUTI: Record<string, string> = { À: 'A', È: 'E', Ì: 'I', Ò: 'O', Ù: 'U', Á: 'A', Í: 'I', Ó: 'O', Ú: 'U', '€': 'EUR', '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...' };

export function codificaTesto(testo: string): number[] {
  const byte: number[] = [];
  for (const c of testo) {
    const s = SOSTITUTI[c];
    if (s) {
      byte.push(...codificaTesto(s));
      continue;
    }
    const codice = c.codePointAt(0)!;
    if (codice === 0x0a || (codice >= 0x20 && codice < 0x7f)) byte.push(codice);
    else byte.push(CP437[c] ?? 0x3f); // '?'
  }
  return byte;
}

/** Costruttore di una pagina ESC/POS. */
export class Foglio {
  private readonly byte: number[] = [ESC, 0x40, ESC, 0x74, 0]; // inizializza, code page 437
  readonly colonne: number;

  constructor(colonne: number) {
    this.colonne = colonne;
  }

  centro() {
    this.byte.push(ESC, 0x61, 1);
    return this;
  }
  sinistra() {
    this.byte.push(ESC, 0x61, 0);
    return this;
  }
  grassetto(attivo: boolean) {
    this.byte.push(ESC, 0x45, attivo ? 1 : 0);
    return this;
  }
  /** 1 = normale, 2 = doppia altezza, 3 = doppia altezza e larghezza */
  grandezza(livello: 1 | 2 | 3) {
    this.byte.push(ESC, 0x21, livello === 1 ? 0x00 : livello === 2 ? 0x10 : 0x30);
    return this;
  }
  riga(testo = '', larghezza = this.colonne) {
    this.byte.push(...codificaTesto(testo.slice(0, larghezza)), 0x0a);
    return this;
  }
  /** Testo a sinistra e a destra sulla stessa riga. */
  colonna(sinistra: string, destra: string) {
    const spazio = Math.max(1, this.colonne - destra.length);
    const testo = sinistra.length >= spazio ? sinistra.slice(0, spazio - 1) : sinistra;
    return this.riga(testo + ' '.repeat(this.colonne - testo.length - destra.length) + destra);
  }
  separatore() {
    return this.riga('-'.repeat(this.colonne));
  }
  avanza(righe = 1) {
    for (let i = 0; i < righe; i++) this.byte.push(0x0a);
    return this;
  }
  /** Fa uscire la carta e taglia; senza taglierina il comando viene ignorato. */
  taglia() {
    this.avanza(5);
    this.byte.push(GS, 0x56, 0x00);
    return this;
  }
  get dati(): Uint8Array {
    return Uint8Array.from(this.byte);
  }
}

export interface DatiComanda {
  evento: string;
  /** Data e ora già formattate nel fuso della festa */
  data: string;
  ora: string;
  numero: number;
  /** Tavolo indicato con l'ordine, se c'è: in grande, per chi porta i piatti */
  tavolo: string | null;
  /** Nome della stampante, stampato in grande se l'ordine esce su più fogli */
  destinazione: string;
  indice: number;
  fogli: number;
  righe: { nome: string; quantita: number; importoCent: number }[];
  totaleCent: number;
  metodo: string;
  ristampa: boolean;
}

const NOMI_METODI: Record<string, string> = { contanti: 'Contanti', satispay: 'Satispay', carta: 'Carta', paypal: 'PayPal' };
export const importo = (cent: number) => (cent / 100).toFixed(2).replace('.', ',');

/** La comanda di un ordine per una stampante: righe di quella stampante, totale dell'ordine. */
export function comanda(d: DatiComanda, colonne: number): Uint8Array {
  const f = new Foglio(colonne);
  f.centro().grassetto(true).riga(d.evento).grassetto(false).riga(d.data);
  if (d.fogli > 1 || d.ristampa) {
    f.separatore().grandezza(2).riga(d.destinazione.toUpperCase()).grandezza(1);
    if (d.fogli > 1) f.grassetto(true).riga(`(${d.indice} di ${d.fogli})`).grassetto(false);
    if (d.ristampa) f.riga('RISTAMPA');
  }
  f.separatore().sinistra().grassetto(true).colonna(`Ordine n. ${d.numero}`, d.ora).grassetto(false);
  if (d.tavolo) {
    // Largo il doppio se ci sta, altrimenti solo più alto: il nome non va tagliato
    const intero = `TAVOLO ${d.tavolo}`;
    const testo = intero.length <= colonne ? intero : d.tavolo;
    f.centro().grandezza(testo.length <= Math.floor(colonne / 2) ? 3 : 2).riga(testo).grandezza(1).sinistra();
  }
  f.separatore();
  for (const r of d.righe) f.colonna(`${r.quantita} x ${r.nome}`, importo(r.importoCent));
  f.separatore().grassetto(true).colonna('TOTALE EUR', importo(d.totaleCent)).grassetto(false);
  f.riga(`Pagamento: ${NOMI_METODI[d.metodo] ?? d.metodo}`).separatore();
  f.centro().riga('Ritira con il numero').grandezza(3).riga(String(d.numero), Math.floor(colonne / 2)).grandezza(1);
  f.avanza().riga('Non è uno scontrino fiscale');
  return f.taglia().dati;
}

/** Foglio di prova per controllare stampante, larghezza e accenti. */
export function paginaProva(nomeStampante: string, colonne: number, quando: string): Uint8Array {
  const f = new Foglio(colonne);
  f.centro().grandezza(2).riga('CUMPA - PROVA').grandezza(1).riga(nomeStampante).riga(quando).separatore();
  f.sinistra().riga('1234567890'.repeat(Math.ceil(colonne / 10)).slice(0, colonne));
  f.riga(`Larghezza: ${colonne} caratteri`).riga('Accenti: à è é ì ò ù').separatore();
  f.centro().grassetto(true).riga('Se leggi tutto, è pronta.').grassetto(false);
  return f.taglia().dati;
}

const INVERSO = new Map(Object.entries(CP437).map(([c, b]) => [b, c]));

/** Testo leggibile di un foglio ESC/POS: per le anteprime e i test. */
export function testoDaEscpos(dati: Uint8Array): string {
  let testo = '';
  for (let i = 0; i < dati.length; i++) {
    const b = dati[i]!;
    if (b === ESC) {
      const comando = dati[i + 1];
      i += comando === 0x40 ? 1 : 2; // ESC @ non ha argomenti, gli altri usati qui uno
    } else if (b === GS) {
      i += 2;
    } else {
      testo += b < 0x80 ? String.fromCharCode(b) : (INVERSO.get(b) ?? '?');
    }
  }
  return testo.replace(/\n{3,}$/, '\n');
}
