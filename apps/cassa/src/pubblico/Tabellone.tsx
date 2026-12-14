import { useCallback, useEffect, useRef, useState } from 'react';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Grid } from '@astryxdesign/core/Grid';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Theme } from '@astryxdesign/core/theme';
import { api, type Tabellone as DatiTabellone } from '../api.ts';
import { cumpaTabelloneTheme } from '../temi/cumpa-tabellone.js';
import '../temi/cumpa-tabellone.css';
import { sbloccaSuono, suonaAvviso } from './avvisi.ts';

/** Tabellone per il televisore: numeri in preparazione e pronti da ritirare. */
export function Tabellone() {
  const [t, setT] = useState<DatiTabellone>({ evento: null, inPreparazione: [], pronti: [] });
  const [suono, setSuono] = useState(false);
  const [offline, setOffline] = useState(false);
  const visti = useRef<Set<number> | null>(null);

  const ricarica = useCallback(async () => {
    try {
      const nuovo = await api.tabellone();
      // Suona quando compare un numero pronto nuovo (non al primo caricamento)
      if (visti.current && nuovo.pronti.some((n) => !visti.current!.has(n))) suonaAvviso();
      visti.current = new Set(nuovo.pronti);
      setT(nuovo);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    document.title = 'Tabellone · Cumpà';
    void ricarica();
    const timer = setInterval(ricarica, 3_000);
    return () => clearInterval(timer);
  }, [ricarica]);

  return (
    <Theme theme={cumpaTabelloneTheme}>
    <VStack padding={6} gap={5} height="100dvh">
      <HStack hAlign="between" vAlign="center">
        <Heading level={1}>{t.evento ?? 'Cumpà'}</Heading>
        <HStack gap={3} vAlign="center">
          {offline && <Text color="secondary">Connessione persa, riprovo…</Text>}
          {!suono && <Button label="Attiva il suono" variant="ghost" onClick={() => setSuono(sbloccaSuono())} />}
        </HStack>
      </HStack>
      <Grid columns={2} gap={6}>
        <Colonna titolo="Pronti, venite a ritirare" numeri={t.pronti} evidenzia />
        <Colonna titolo="In preparazione" numeri={t.inPreparazione} />
      </Grid>
    </VStack>
    </Theme>
  );
}

function Colonna({ titolo, numeri, evidenzia = false }: { titolo: string; numeri: number[]; evidenzia?: boolean }) {
  return (
    <VStack gap={4}>
      <Heading level={2}>{titolo}</Heading>
      <Divider />
      {numeri.length === 0 ? (
        <Text color="secondary">—</Text>
      ) : (
        <Grid columns={{ minWidth: 220 }} gap={4}>
          {numeri.map((n, i) => (
            <Card key={n} padding={4} variant={evidenzia ? (i === 0 ? 'green' : 'muted') : undefined}>
              <HStack hAlign="center">
                <Heading level={3} type={evidenzia && i === 0 ? 'display-1' : 'display-2'}>
                  {n}
                </Heading>
              </HStack>
            </Card>
          ))}
        </Grid>
      )}
    </VStack>
  );
}
