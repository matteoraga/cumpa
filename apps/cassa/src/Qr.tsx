import { useMemo } from 'react';
import { encode } from 'uqr';

/**
 * Codice QR in SVG. Sempre nero su bianco, anche in tema scuro: molte
 * fotocamere non leggono i QR a colori invertiti.
 */
export function Qr({ testo, dimensione = 240, etichetta }: { testo: string; dimensione?: number; etichetta: string }) {
  const qr = useMemo(() => encode(testo, { ecc: 'M', border: 2 }), [testo]);
  const percorso = useMemo(
    () =>
      qr.data
        .flatMap((riga, y) => riga.map((nero, x) => (nero ? `M${x} ${y}h1v1h-1z` : '')))
        .join(''),
    [qr],
  );
  return (
    <svg role="img" aria-label={etichetta} width={dimensione} height={dimensione} viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="white" />
      <path d={percorso} fill="black" />
    </svg>
  );
}
