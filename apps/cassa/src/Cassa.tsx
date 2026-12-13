import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layout, LayoutContent, LayoutPanel, LayoutHeader, LayoutFooter } from '@astryxdesign/core/Layout';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Grid } from '@astryxdesign/core/Grid';
import { ClickableCard } from '@astryxdesign/core/ClickableCard';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { List } from '@astryxdesign/core/List';
import { Item } from '@astryxdesign/core/Item';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { Dialog } from '@astryxdesign/core/Dialog';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Divider } from '@astryxdesign/core/Divider';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { api, centesimi, euro, type Categoria, type Evento, type Ordine, type Prodotto } from './api.ts';

const SCONTRINI = ['1', '2', '3'] as const;
type IdScontrino = (typeof SCONTRINI)[number];
/** Quantità per prodotto, nell'ordine in cui sono stati aggiunti */
type Scontrino = [string, number][];
type Scontrini = Record<IdScontrino, Scontrino>;

const CHIAVE = 'cumpa.scontrini';
const vuoti = (): Scontrini => ({ '1': [], '2': [], '3': [] });

/** Gli scontrini aperti restano sul tablet anche se la pagina si ricarica. */
function caricaScontrini(): Scontrini {
  try {
    return { ...vuoti(), ...JSON.parse(localStorage.getItem(CHIAVE) ?? '{}') };
  } catch {
    return vuoti();
  }
}

export function Cassa({ evento }: { evento: Evento | null }) {
  const [categorie, setCategorie] = useState<Categoria[]>([]);
  const [scontrini, setScontrini] = useState<Scontrini>(caricaScontrini);
  const [attivo, setAttivo] = useState<IdScontrino>('1');
  const [ultimi, setUltimi] = useState<Ordine[]>([]);
  const [errore, setErrore] = useState<string | null>(null);
  const [esito, setEsito] = useState<string | null>(null);
  const [incasso, setIncasso] = useState(false);
  const [ricevuti, setRicevuti] = useState('');
  const [inCorso, setInCorso] = useState(false);

  const ricarica = useCallback(async () => {
    try {
      const [menu, ordini] = await Promise.all([api.menu(), api.ultimiOrdini()]);
      setCategorie(menu.categorie);
      setUltimi(ordini);
    } catch (e) {
      setErrore((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void ricarica();
    const timer = setInterval(ricarica, 15_000);
    return () => clearInterval(timer);
  }, [ricarica]);

  useEffect(() => localStorage.setItem(CHIAVE, JSON.stringify(scontrini)), [scontrini]);

  const prodotti = useMemo(() => new Map(categorie.flatMap((c) => c.prodotti.map((p) => [p.id, p] as const))), [categorie]);
  const righe = scontrini[attivo].filter(([id]) => prodotti.has(id));
  const totale = righe.reduce((s, [id, q]) => s + prodotti.get(id)!.prezzoCent * q, 0);
  const pezzi = (id: IdScontrino) => scontrini[id].reduce((s, [, q]) => s + q, 0);

  const cambia = (prodottoId: string, delta: number) =>
    setScontrini((tutti) => {
      const corrente = tutti[attivo];
      const esiste = corrente.find(([id]) => id === prodottoId);
      const aggiornato: Scontrino = esiste
        ? corrente.map(([id, q]) => [id, id === prodottoId ? q + delta : q] as [string, number]).filter(([, q]) => q > 0)
        : delta > 0
          ? [...corrente, [prodottoId, delta]]
          : corrente;
      return { ...tutti, [attivo]: aggiornato };
    });

  const svuota = () => setScontrini((tutti) => ({ ...tutti, [attivo]: [] }));

  // Scorciatoie: 1/2/3 cambiano scontrino, N lo svuota (come nella cassa precedente)
  useEffect(() => {
    const tasto = (e: KeyboardEvent) => {
      if (incasso || e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey) return;
      if (SCONTRINI.includes(e.key as IdScontrino)) setAttivo(e.key as IdScontrino);
      if (e.key.toLowerCase() === 'n') svuota();
    };
    window.addEventListener('keydown', tasto);
    return () => window.removeEventListener('keydown', tasto);
  });

  const conferma = async () => {
    setInCorso(true);
    setErrore(null);
    try {
      const ordine = await api.creaOrdine(
        righe.map(([prodottoId, quantita]) => ({ prodottoId, quantita })),
        'contanti',
      );
      const resto = centesimi(ricevuti);
      setEsito(
        `Ordine n. ${ordine.numero}: ${euro(ordine.totaleCent)}` + (resto !== null && resto >= ordine.totaleCent ? `, resto ${euro(resto - ordine.totaleCent)}` : ''),
      );
      svuota();
      setIncasso(false);
      setRicevuti('');
      await ricarica();
    } catch (e) {
      setErrore((e as Error).message);
      setIncasso(false);
      await ricarica();
    } finally {
      setInCorso(false);
    }
  };

  const azione = async (fn: () => Promise<unknown>) => {
    setErrore(null);
    try {
      await fn();
    } catch (e) {
      setErrore((e as Error).message);
    }
    await ricarica();
  };

  const ricevutiCent = centesimi(ricevuti);
  const resto = ricevutiCent !== null ? ricevutiCent - totale : null;

  if (!evento) {
    return (
      <VStack padding={6}>
        <Banner status="warning" title="Nessun evento attivo" description="Un amministratore deve creare e attivare l’evento prima di vendere." />
      </VStack>
    );
  }

  return (
    <>
    <Layout
      content={
        <LayoutContent padding={4}>
          <VStack gap={6}>
            {errore && <Banner status="error" title={errore} onDismiss={() => setErrore(null)} />}
            {esito && <Banner status="success" title={esito} onDismiss={() => setEsito(null)} />}
            {categorie.map((c) => (
              <VStack key={c.id} gap={2}>
                <Heading level={2}>{c.nome}</Heading>
                <Grid columns={{ minWidth: 150 }} gap={2}>
                  {c.prodotti.map((p) => (
                    <Riquadro key={p.id} prodotto={p} onAggiungi={() => cambia(p.id, 1)} onEsaurito={(v) => azione(() => api.esaurito(p.id, v))} />
                  ))}
                </Grid>
              </VStack>
            ))}
          </VStack>
        </LayoutContent>
      }
      end={
        <LayoutPanel width={380} hasDivider isScrollable={false} label="Scontrino">
          <Layout
            header={
              <LayoutHeader padding={3} hasDivider>
                <TabList value={attivo} onChange={(v) => setAttivo(v as IdScontrino)}>
                  {SCONTRINI.map((id) => (
                    <Tab key={id} value={id} label={`Scontrino ${id}`} endContent={pezzi(id) ? <Badge label={pezzi(id)} /> : undefined} />
                  ))}
                </TabList>
              </LayoutHeader>
            }
            content={
              <LayoutContent padding={3}>
                <VStack gap={4}>
                  {righe.length === 0 ? (
                    <Text color="secondary">Tocca un prodotto per aggiungerlo.</Text>
                  ) : (
                    <List hasDividers header={<HStack hAlign="end"><Button label="Svuota scontrino" variant="ghost" size="sm" onClick={svuota} /></HStack>}>
                      {righe.map(([id, q]) => {
                        const p = prodotti.get(id)!;
                        return (
                          <Item
                            key={id}
                            label={`${q} × ${p.nome}`}
                            description={euro(p.prezzoCent * q)}
                            endContent={
                              <HStack gap={1}>
                                <Button label={`Togli una ${p.nome}`} size="sm" onClick={() => cambia(id, -1)}>
                                  −
                                </Button>
                                <Button label={`Aggiungi una ${p.nome}`} size="sm" onClick={() => cambia(id, 1)}>
                                  +
                                </Button>
                              </HStack>
                            }
                          />
                        );
                      })}
                    </List>
                  )}
                  <Divider />
                  <UltimiOrdini
                    ordini={ultimi}
                    onAnnulla={(o) => azione(() => api.annulla(o.id))}
                    onConsegna={(o) => azione(() => api.consegna(o.id))}
                    onRistampa={(o) => azione(() => api.ristampa(o.id))}
                  />
                </VStack>
              </LayoutContent>
            }
            footer={
              <LayoutFooter padding={3} hasDivider>
                <VStack gap={3}>
                  <HStack hAlign="between" vAlign="center">
                    <Text type="large">Totale</Text>
                    <Heading level={2}>{euro(totale)}</Heading>
                  </HStack>
                  <Button label="Incassa contanti" variant="primary" size="lg" width="100%" isDisabled={righe.length === 0} onClick={() => setIncasso(true)} />
                </VStack>
              </LayoutFooter>
            }
          />
        </LayoutPanel>
      }
    />
    <Dialog isOpen={incasso} onOpenChange={setIncasso} purpose="form" width={420} padding={6}>
      <VStack gap={4}>
        <Heading level={2}>Incasso in contanti</Heading>
        <HStack hAlign="between" vAlign="center">
          <Text type="large">Totale</Text>
          <Heading level={2}>{euro(totale)}</Heading>
        </HStack>
        <TextInput
          label="Contanti ricevuti"
          description="Facoltativo: serve a calcolare il resto."
          placeholder="Es. 20"
          value={ricevuti}
          onChange={setRicevuti}
          status={resto !== null && resto < 0 ? { type: 'warning', message: 'Importo inferiore al totale' } : undefined}
        />
        {resto !== null && resto >= 0 && (
          <HStack hAlign="between" vAlign="center">
            <Text type="large">Resto</Text>
            <Heading level={2}>{euro(resto)}</Heading>
          </HStack>
        )}
        <HStack gap={2} hAlign="end">
          <Button label="Annulla" onClick={() => setIncasso(false)} />
          <Button label="Conferma incasso" variant="primary" isLoading={inCorso} onClick={conferma} />
        </HStack>
      </VStack>
    </Dialog>
    </>
  );
}

function Riquadro({ prodotto: p, onAggiungi, onEsaurito }: { prodotto: Prodotto; onAggiungi: () => void; onEsaurito: (v: boolean) => void }) {
  return (
    <ClickableCard label={`Aggiungi ${p.nome}`} variant={p.esaurito ? 'muted' : p.colore} padding={3} height={112} isDisabled={p.esaurito} onClick={onAggiungi}>
      <VStack gap={1} height="100%" hAlign="stretch" vAlign="between">
        <VStack gap={0.5}>
          <Text weight="semibold">{p.nome}</Text>
          <Text color="secondary">{euro(p.prezzoCent)}</Text>
        </VStack>
        <HStack hAlign={p.esaurito ? 'between' : 'end'} vAlign="center">
          {p.esaurito && <Badge variant="error" label="Esaurito" />}
          <Button label={`${p.esaurito ? 'Rendi disponibile' : 'Segna esaurito'}: ${p.nome}`} variant="ghost" size="sm" onClick={() => onEsaurito(!p.esaurito)}>
            {p.esaurito ? 'Rendi disponibile' : 'Segna esaurito'}
          </Button>
        </HStack>
      </VStack>
    </ClickableCard>
  );
}

/** "2 Margherita, 1 Birra": i pezzi della cucina sono righe separate, qui si sommano */
function riepilogo(o: Ordine): string {
  const conteggi = new Map<string, number>();
  for (const r of o.righe) conteggi.set(r.nome, (conteggi.get(r.nome) ?? 0) + r.quantita);
  return [...conteggi].map(([nome, q]) => `${q} ${nome}`).join(', ');
}

function UltimiOrdini({
  ordini,
  onAnnulla,
  onConsegna,
  onRistampa,
}: {
  ordini: Ordine[];
  onAnnulla: (o: Ordine) => void;
  onConsegna: (o: Ordine) => void;
  onRistampa: (o: Ordine) => void;
}) {
  if (ordini.length === 0) return null;
  return (
    <List header={<Heading level={3}>Ultimi ordini</Heading>} hasDividers>
      {ordini.map((o) => {
        const iniziato = o.righe.some((r) => r.statoCucina === 'preparazione' || r.statoCucina === 'pronto');
        const azioni = [
          ...(o.stampa !== 'nessuna' ? [{ label: 'Ristampa comanda', onClick: () => onRistampa(o) }] : []),
          ...(o.stato === 'attivo' && !iniziato ? [{ label: 'Annulla ordine', variant: 'destructive' as const, onClick: () => onAnnulla(o) }] : []),
        ];
        return (
          <Item
            key={o.id}
            label={`N. ${o.numero} · ${euro(o.totaleCent)}`}
            description={riepilogo(o)}
            endContent={
              <HStack gap={1} vAlign="center">
                {o.stampa === 'errore' && <Badge variant="error" label="Non stampato" />}
                {o.stato === 'attivo' ? (
                  <Button label="Consegnato" size="sm" onClick={() => onConsegna(o)} />
                ) : (
                  <Badge label={o.stato === 'annullato' ? 'Annullato' : 'Consegnato'} variant={o.stato === 'annullato' ? 'error' : 'neutral'} />
                )}
                {azioni.length > 0 && (
                  <DropdownMenu button={{ label: `Altre azioni per l'ordine ${o.numero}`, size: 'sm', variant: 'ghost', isIconOnly: true, icon: <Icon icon="moreHorizontal" /> }} alignment="end" items={azioni} />
                )}
              </HStack>
            }
          />
        );
      })}
    </List>
  );
}
