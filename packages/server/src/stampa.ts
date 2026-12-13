/**
 * Processo di stampa per Node (Raspberry Pi della festa): prende le comande
 * dalla coda e le manda alle stampanti termiche.
 */
import { createConnection } from 'node:net';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { prossimeStampe, segnaErroreStampa, segnaStampata, testoDaEscpos, type Db, type LavoroStampa } from '@cumpa/core';

export interface OpzioniStampa {
  /** Fuso orario stampato sulle comande */
  fusoOrario?: string;
  /** Dove l'indirizzo "prova" salva i fogli */
  cartellaProva?: string;
  /** Pausa tra due comande sulle stampanti senza taglierina, per strapparle */
  pausaSenzaTaglioMs?: number;
  intervalloMs?: number;
}

async function scriviDispositivo(percorso: string, dati: Uint8Array): Promise<void> {
  const file = await open(percorso, 'w');
  try {
    await file.write(dati);
  } finally {
    await file.close();
  }
}

function primaUsb(): string {
  for (const cartella of ['/dev/usb', '/dev']) {
    try {
      const lp = readdirSync(cartella).filter((f) => /^lp\d+$/.test(f)).sort()[0];
      if (lp) return join(cartella, lp);
    } catch {
      // cartella assente (per esempio su macOS)
    }
  }
  throw new Error('Nessuna stampante USB trovata: è collegata e accesa?');
}

/**
 * Stampa di rete (porta 9100). Prima chiede lo stato con DLE EOT: una
 * connessione aperta non basta a dire che dall'altra parte c'è una stampante,
 * e così si scopre anche se la carta è finita.
 */
function inviaRete(indirizzo: string, dati: Uint8Array, attesaMs = 3_000): Promise<void> {
  const [host, porta] = indirizzo.split(':') as [string, string];
  return new Promise((risolvi, rifiuta) => {
    const socket = createConnection({ host, port: Number(porta) });
    let fase: 'stato' | 'carta' | 'stampa' = 'stato';
    const fallisci = (messaggio: string) => {
      socket.destroy();
      rifiuta(new Error(messaggio));
    };
    socket.setTimeout(attesaMs, () =>
      fallisci(fase === 'stampa' ? `La stampante ${indirizzo} non risponde` : `A ${indirizzo} non risponde una stampante ESC/POS`),
    );
    socket.once('error', (e) => fallisci(`Stampante ${indirizzo}: ${e.message}`));
    socket.once('connect', () => socket.write(Uint8Array.from([0x10, 0x04, 0x01]))); // DLE EOT 1: stato
    socket.on('data', (risposta: Buffer) => {
      const b = risposta[risposta.length - 1]!;
      if (fase === 'stato') {
        if ((b & 0x93) !== 0x12) return fallisci(`A ${indirizzo} non risponde una stampante ESC/POS`);
        if (b & 0x08) return fallisci(`La stampante ${indirizzo} è fuori linea (coperchio aperto o carta finita?)`);
        fase = 'carta';
        socket.write(Uint8Array.from([0x10, 0x04, 0x04])); // DLE EOT 4: sensore della carta
      } else if (fase === 'carta') {
        if ((b & 0x60) === 0x60) return fallisci(`Carta finita nella stampante ${indirizzo}`);
        fase = 'stampa';
        socket.end(dati, () => risolvi());
      }
    });
  });
}

export async function invia(indirizzo: string, dati: Uint8Array, opzioni: { cartellaProva: string; nome: string }): Promise<void> {
  if (indirizzo === 'prova') {
    mkdirSync(opzioni.cartellaProva, { recursive: true });
    const base = join(opzioni.cartellaProva, `${new Date().toISOString().replace(/[:.]/g, '-')}-${opzioni.nome.replace(/[^\p{L}\p{N}_-]/gu, '_')}`);
    writeFileSync(`${base}.bin`, dati);
    writeFileSync(`${base}.txt`, testoDaEscpos(dati));
    return;
  }
  if (indirizzo === 'usb') return scriviDispositivo(primaUsb(), dati);
  if (indirizzo.startsWith('/dev/')) return scriviDispositivo(indirizzo, dati);
  return inviaRete(indirizzo, dati);
}

const attendi = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Avvia il processo di stampa. Ogni stampante lavora una comanda alla volta;
 * stampanti diverse vanno in parallelo. Restituisce la funzione per fermarlo.
 */
export function avviaStampa(db: Db, opzioni: OpzioniStampa = {}): () => void {
  const fusoOrario = opzioni.fusoOrario ?? 'Europe/Rome';
  const cartellaProva = opzioni.cartellaProva ?? 'stampe-prova';
  const pausa = opzioni.pausaSenzaTaglioMs ?? 4_000;
  const occupate = new Set<string>();
  let attivo = true;

  const lavora = async (lavori: LavoroStampa[]) => {
    for (const l of lavori) {
      if (!attivo) return;
      try {
        await invia(l.stampante.indirizzo, l.dati, { cartellaProva, nome: l.stampante.nome });
        await segnaStampata(db, l.id);
        console.log(`Stampa: ${l.descrizione} su ${l.stampante.nome}`);
        if (!l.stampante.taglio) await attendi(pausa);
      } catch (e) {
        const messaggio = (e as Error).message;
        await segnaErroreStampa(db, l.id, messaggio);
        console.error(`Stampa non riuscita (${l.descrizione} su ${l.stampante.nome}): ${messaggio}`);
        return; // stampante in errore: le altre comande aspettano il prossimo giro
      }
    }
  };

  const giro = async () => {
    const lavori = await prossimeStampe(db, { fusoOrario });
    const perStampante = new Map<string, LavoroStampa[]>();
    for (const l of lavori) {
      if (occupate.has(l.stampante.id)) continue;
      perStampante.set(l.stampante.id, [...(perStampante.get(l.stampante.id) ?? []), l]);
    }
    for (const [id, coda] of perStampante) {
      occupate.add(id);
      void lavora(coda).finally(() => occupate.delete(id));
    }
  };

  const timer = setInterval(() => {
    if (attivo) giro().catch((e) => console.error('Coda di stampa:', e));
  }, opzioni.intervalloMs ?? 1_000);
  return () => {
    attivo = false;
    clearInterval(timer);
  };
}
