/** Errore previsto, con un codice stabile per l'interfaccia e un messaggio leggibile. */
export class ErroreCumpa extends Error {
  readonly status: number;
  readonly codice: string;

  constructor(status: number, codice: string, messaggio?: string) {
    super(messaggio ?? codice);
    this.status = status;
    this.codice = codice;
  }
}

export const richiesta = (codice: string, messaggio?: string) => new ErroreCumpa(400, codice, messaggio);
export const nonAutorizzato = (messaggio = 'Accesso richiesto') => new ErroreCumpa(401, 'non_autenticato', messaggio);
export const vietato = (messaggio = 'Operazione non consentita') => new ErroreCumpa(403, 'vietato', messaggio);
export const nonTrovato = (codice: string, messaggio?: string) => new ErroreCumpa(404, codice, messaggio);
export const conflitto = (codice: string, messaggio?: string) => new ErroreCumpa(409, codice, messaggio);
