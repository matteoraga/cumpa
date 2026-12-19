import { useCallback, useEffect, useRef, useState } from 'react';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { List } from '@astryxdesign/core/List';
import { Item } from '@astryxdesign/core/Item';
import { Spinner } from '@astryxdesign/core/Spinner';
import { api, euro, ErroreApi, type Biglietto as DatiBiglietto } from '../api.ts';
import { sbloccaSuono, schermoAcceso, suonaAvviso, vibra } from './avvisi.ts';

const FINALI = new Set(['consegnato', 'annullato', 'scaduto']);
const minutiMancanti = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60_000));

/** Pagina del cliente: numero, stato dell'ordine, avviso quando è pronto. */
export function Biglietto({ token }: { token: string }) {
  const [b, setB] = useState<DatiBiglietto | null>(null);
  const [errore, setErrore] = useState<string | null>(null);
  const [suono, setSuono] = useState(false);
  const [acceso, setAcceso] = useState(false);
  const [pagando, setPagando] = useState(false);
  const statoPrima = useRef<string | null>(null);

  const ricarica = useCallback(async () => {
    try {
      const nuovo = await api.biglietto(token);
      if (statoPrima.current && statoPrima.current !== 'pronto' && nuovo.stato === 'pronto') {
        vibra();
        suonaAvviso();
      }
      statoPrima.current = nuovo.stato;
      setB(nuovo);
      setErrore(null);
    } catch (e) {
      setErrore(e instanceof ErroreApi && e.status === 404 ? 'Biglietto non trovato: controlla il link.' : 'Connessione assente, riprovo…');
    }
  }, [token]);

  // Satispay apre la sua pagina (sul telefono, la sua app) e poi riporta qui
  const paga = async () => {
    setPagando(true);
    try {
      location.assign((await api.pagaSatispay(token)).url);
    } catch (e) {
      setErrore((e as Error).message);
      setPagando(false);
      await ricarica();
    }
  };

  useEffect(() => {
    void ricarica();
    const timer = setInterval(() => {
      if (!statoPrima.current || !FINALI.has(statoPrima.current)) void ricarica();
    }, 4_000);
    return () => clearInterval(timer);
  }, [ricarica]);

  useEffect(() => {
    document.title = b?.stato === 'pronto' ? `Pronto! N. ${b.numero}` : b?.numero ? `N. ${b.numero} · Cumpà` : 'Il tuo ordine · Cumpà';
  }, [b]);

  if (!b) {
    return (
      <VStack height="100dvh" hAlign="center" vAlign="center" padding={6} gap={3}>
        {errore ? <Banner status="error" title={errore} /> : <Spinner label="Caricamento del biglietto" />}
      </VStack>
    );
  }

  return (
    <VStack padding={4} gap={4} hAlign="center">
      <VStack gap={4} width="100%" maxWidth={480}>
        <Text color="secondary">{b.evento}</Text>
        {errore && <Banner status="warning" title={errore} />}

        {b.stato === 'da_pagare' ? (
          <Card padding={6}>
            <VStack gap={3} hAlign="center">
              <Badge variant="warning" label="Da pagare" />
              {b.codice ? (
                <>
                  <Text>Mostra questo codice alla cassa</Text>
                  <Heading level={1} type="display-1">
                    {b.codice}
                  </Heading>
                </>
              ) : (
                <Text>Paga per confermare l'ordine: va in cucina appena il pagamento arriva.</Text>
              )}
              <Heading level={2}>{euro(b.totaleCent)}</Heading>
              {b.satispay && (
                <VStack gap={1} width="100%" hAlign="center">
                  {b.codice && <Text color="secondary">oppure, senza fare la fila</Text>}
                  <Button label="Paga con Satispay" variant="primary" size="lg" width="100%" isLoading={pagando} onClick={paga} />
                </VStack>
              )}
              {b.soloOnline && !b.satispay && <Banner status="error" title="Il pagamento online non è disponibile" description="Ordina alla cassa." />}
              {b.scadeAt && <Text color="secondary">L'ordine scade tra {minutiMancanti(b.scadeAt)} minuti se non lo paghi.</Text>}
            </VStack>
          </Card>
        ) : (
          <Card padding={6} variant={b.stato === 'pronto' ? 'green' : undefined}>
            <VStack gap={3} hAlign="center">
              <StatoBadge stato={b.stato} />
              <Text>Il tuo numero</Text>
              <Heading level={1} type="display-1">
                {b.numero ?? '—'}
              </Heading>
              {b.stato === 'pronto' && <Heading level={2}>Vieni a ritirare!</Heading>}
              {b.stato === 'in_preparazione' && b.pezziTotali > 0 && (
                <VStack gap={1} width="100%">
                  <ProgressBar label="Pezzi pronti" value={b.pezziPronti} max={b.pezziTotali} />
                  <Text color="secondary">
                    {b.pezziPronti} di {b.pezziTotali} pronti
                  </Text>
                </VStack>
              )}
              {b.stato === 'scaduto' && <Text>Non è stato pagato in tempo: rifai l'ordine.</Text>}
            </VStack>
          </Card>
        )}

        {!FINALI.has(b.stato) && b.stato !== 'pronto' && (
          <Card padding={4}>
            <VStack gap={2}>
              <Text>Tieni aperta questa pagina: quando è pronto il telefono vibra{suono ? ' e suona' : ''}.</Text>
              <HStack gap={2} wrap="wrap">
                {!suono && <Button label="Attiva il suono" onClick={() => setSuono(sbloccaSuono())} />}
                {!acceso && 'wakeLock' in navigator && (
                  <Button label="Tieni lo schermo acceso" variant="ghost" onClick={async () => setAcceso(await schermoAcceso())} />
                )}
              </HStack>
            </VStack>
          </Card>
        )}

        <List hasDividers header={<Heading level={3}>Il tuo ordine</Heading>}>
          {b.righe.map((r) => (
            <Item key={r.nome} label={`${r.quantita} × ${r.nome}`} />
          ))}
        </List>
        <HStack hAlign="between">
          <Text color="secondary">Totale</Text>
          <Text weight="semibold">{euro(b.totaleCent)}</Text>
        </HStack>
      </VStack>
    </VStack>
  );
}

function StatoBadge({ stato }: { stato: DatiBiglietto['stato'] }) {
  const etichette: Record<DatiBiglietto['stato'], [string, 'warning' | 'success' | 'neutral' | 'error' | 'info']> = {
    da_pagare: ['Da pagare', 'warning'],
    in_preparazione: ['In preparazione', 'info'],
    pronto: ['Pronto', 'success'],
    consegnato: ['Ritirato', 'neutral'],
    annullato: ['Annullato', 'error'],
    scaduto: ['Scaduto', 'error'],
  };
  const [label, variant] = etichette[stato];
  return <Badge variant={variant} label={label} />;
}
