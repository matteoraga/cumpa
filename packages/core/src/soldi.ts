const formato = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });

/** 1250 → "12,50 €". Gli importi viaggiano sempre in centesimi interi. */
export function formattaEuro(cent: number): string {
  return formato.format(cent / 100);
}
