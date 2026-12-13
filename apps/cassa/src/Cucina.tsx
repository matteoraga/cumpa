import { useCallback, useEffect, useState } from 'react';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Grid } from '@astryxdesign/core/Grid';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { List } from '@astryxdesign/core/List';
import { Item } from '@astryxdesign/core/Item';
import { api, type PezzoCucina } from './api.ts';

const ora = (iso: string) => new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

/** Coda della cucina: un riquadro per ordine, un pezzo per riga, dal più vecchio. */
export function Cucina() {
  const [pezzi, setPezzi] = useState<PezzoCucina[]>([]);
  const [errore, setErrore] = useState<string | null>(null);

  const ricarica = useCallback(async () => {
    try {
      setPezzi(await api.cucina());
    } catch (e) {
      setErrore((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void ricarica();
    const timer = setInterval(ricarica, 4_000);
    return () => clearInterval(timer);
  }, [ricarica]);

  const avanza = async (id: string) => {
    setErrore(null);
    try {
      await api.avanza(id);
    } catch (e) {
      setErrore((e as Error).message);
    }
    await ricarica();
  };

  const ordini = [...new Map(pezzi.map((p) => [p.ordineId, p])).values()].map((primo) => ({
    ...primo,
    pezzi: pezzi.filter((p) => p.ordineId === primo.ordineId),
  }));

  return (
    <VStack gap={4} padding={4}>
      {errore && <Banner status="error" title={errore} onDismiss={() => setErrore(null)} />}
      {ordini.length === 0 ? (
        <Text color="secondary">Nessun piatto da preparare.</Text>
      ) : (
        <Grid columns={{ minWidth: 280 }} gap={3}>
          {ordini.map((o) => (
            <Card key={o.ordineId} padding={4}>
              <VStack gap={2}>
                <HStack hAlign="between" vAlign="center">
                  <Heading level={2}>N. {o.numero}</Heading>
                  <Text color="secondary">{ora(o.creatoAt)}</Text>
                </HStack>
                <List hasDividers>
                  {o.pezzi.map((p) => (
                    <Item
                      key={p.id}
                      label={p.nome}
                      description={p.categoria}
                      endContent={
                        <HStack gap={2} vAlign="center">
                          {p.stato === 'preparazione' && <Badge variant="warning" label="In preparazione" />}
                          <Button
                            label={p.stato === 'arrivo' ? 'Inizia' : 'Pronto'}
                            variant={p.stato === 'arrivo' ? 'secondary' : 'primary'}
                            size="sm"
                            onClick={() => avanza(p.id)}
                          />
                        </HStack>
                      }
                    />
                  ))}
                </List>
              </VStack>
            </Card>
          ))}
        </Grid>
      )}
    </VStack>
  );
}
