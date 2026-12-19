import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { List } from '@astryxdesign/core/List';
import { Item } from '@astryxdesign/core/Item';
import { Spinner } from '@astryxdesign/core/Spinner';
import { TextInput } from '@astryxdesign/core/TextInput';
import { api, euro, type MenuPubblico } from '../api.ts';

const CHIAVE_ORDINE = 'cumpa.mioOrdine';
/** Lo stesso tetto del server: oltre, si ordina alla cassa */
const MAX_PEZZI = 30;

function ordineSalvato(): string | null {
  try {
    const token = localStorage.getItem(CHIAVE_ORDINE);
    return token && /^[A-Za-z0-9_-]{22}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

/** Pagina del cliente: sceglie dal menu sul telefono, poi paga alla cassa col codice. */
export function Ordina() {
  const [menu, setMenu] = useState<MenuPubblico | null>(null);
  const [errore, setErrore] = useState<string | null>(null);
  const [quantita, setQuantita] = useState<Record<string, number>>({});
  const [nome, setNome] = useState('');
  const [invio, setInvio] = useState(false);
  const [precedente] = useState(ordineSalvato);
  // Il QR di un tavolo porta il numero nell'indirizzo: /ordina?tavolo=12
  const tavolo = useMemo(() => new URLSearchParams(location.search).get('tavolo')?.trim().slice(0, 20) || null, []);

  const ricarica = useCallback(async () => {
    try {
      setMenu(await api.menuPubblico());
    } catch {
      setErrore('Connessione assente: controlla la rete e riprova.');
    }
  }, []);

  useEffect(() => {
    document.title = 'Ordina · Cumpà';
    void ricarica();
    // Prezzi ed esauriti cambiano durante la festa
    const timer = setInterval(ricarica, 20_000);
    return () => clearInterval(timer);
  }, [ricarica]);

  const prodotti = useMemo(() => new Map((menu?.categorie ?? []).flatMap((c) => c.prodotti.map((p) => [p.id, p] as const))), [menu]);
  // Ciò che nel frattempo è finito o è stato tolto dal menu non si ordina
  const righe = Object.entries(quantita).filter(([id, q]) => q > 0 && prodotti.has(id) && !prodotti.get(id)!.esaurito);
  const pezzi = righe.reduce((s, [, q]) => s + q, 0);
  const totale = righe.reduce((s, [id, q]) => s + prodotti.get(id)!.prezzoCent * q, 0);

  const cambia = (id: string, delta: number) => setQuantita((q) => ({ ...q, [id]: Math.max(0, (q[id] ?? 0) + delta) }));

  const invia = async () => {
    setInvio(true);
    setErrore(null);
    try {
      const ordine = await api.ordinaDaTelefono({
        righe: righe.map(([prodottoId, q]) => ({ prodottoId, quantita: q })),
        nome: nome.trim() || undefined,
        tavolo: tavolo ?? undefined,
      });
      try {
        localStorage.setItem(CHIAVE_ORDINE, ordine.token);
      } catch {
        // Navigazione privata: il biglietto si apre lo stesso
      }
      location.assign(`/b/${ordine.token}`);
    } catch (e) {
      setErrore((e as Error).message);
      setInvio(false);
      await ricarica();
    }
  };

  if (!menu) {
    return (
      <VStack height="100dvh" hAlign="center" vAlign="center" padding={6} gap={3}>
        {errore ? <Banner status="error" title={errore} /> : <Spinner label="Caricamento del menu" />}
      </VStack>
    );
  }

  if (!menu.evento) {
    return (
      <VStack height="100dvh" hAlign="center" vAlign="center" padding={6}>
        <Banner status="info" title="In questo momento non si può ordinare" description="La festa non è ancora aperta, oppure è finita." />
      </VStack>
    );
  }

  return (
    <VStack height="100dvh">
      <Layout
        contentWidth={520}
        content={
          <LayoutContent padding={4}>
            <VStack gap={5}>
              <VStack gap={1}>
                <Text color="secondary">{menu.evento}</Text>
                <Heading level={1}>Ordina dal telefono</Heading>
                {menu.aperto && (
                  <Text color="secondary">
                    {menu.pagamento === 'online' ? "Scegli, invia l'ordine e paga subito con Satispay" : "Scegli, invia l'ordine e paga alla cassa col codice che ricevi"}
                    {tavolo ? ` · Tavolo ${tavolo}` : ''}.
                  </Text>
                )}
              </VStack>
              {!menu.aperto && <Banner status="warning" title="Gli ordini dal telefono sono chiusi" description="Puoi guardare il menu, poi ordina alla cassa." />}
              {errore && <Banner status="error" title={errore} onDismiss={() => setErrore(null)} />}
              {precedente && (
                <Banner
                  status="info"
                  title="Hai già fatto un ordine da questo telefono"
                  endContent={<Button label="Apri il biglietto" size="sm" href={`/b/${precedente}`} />}
                />
              )}
              {menu.categorie.map((c) => (
                <List key={c.nome} hasDividers header={<Heading level={2}>{c.nome}</Heading>}>
                  {c.prodotti.map((p) => {
                    const q = p.esaurito ? 0 : (quantita[p.id] ?? 0);
                    return (
                      <Item
                        key={p.id}
                        label={p.nome}
                        description={euro(p.prezzoCent)}
                        isDisabled={p.esaurito}
                        endContent={
                          p.esaurito ? (
                            <Badge variant="error" label="Esaurito" />
                          ) : menu.aperto ? (
                            <HStack gap={2} vAlign="center">
                              {q > 0 && (
                                <>
                                  <Button label={`Togli: ${p.nome}`} onClick={() => cambia(p.id, -1)}>
                                    −
                                  </Button>
                                  <Text weight="semibold">{q}</Text>
                                </>
                              )}
                              <Button label={`Aggiungi: ${p.nome}`} variant={q > 0 ? undefined : 'primary'} isDisabled={pezzi >= MAX_PEZZI} onClick={() => cambia(p.id, 1)}>
                                +
                              </Button>
                            </HStack>
                          ) : undefined
                        }
                      />
                    );
                  })}
                </List>
              ))}
              {menu.categorie.length === 0 && <Text color="secondary">Il menu non è ancora pronto.</Text>}
              {menu.aperto && pezzi > 0 && (
                <TextInput
                  label="Il tuo nome"
                  description="Aiuta la cassa a trovare il tuo ordine."
                  value={nome}
                  onChange={(v) => setNome(v.slice(0, 40))}
                  autoComplete="given-name"
                  isOptional
                />
              )}
              {pezzi >= MAX_PEZZI && <Text color="secondary">Dal telefono si ordinano al massimo {MAX_PEZZI} pezzi: per di più passa alla cassa.</Text>}
            </VStack>
          </LayoutContent>
        }
        footer={
          menu.aperto ? (
            <LayoutFooter padding={3} hasDivider>
              <VStack gap={2}>
                <HStack hAlign="between" vAlign="center">
                  <Text type="large">
                    {pezzi === 0 ? 'Nessun prodotto' : pezzi === 1 ? '1 prodotto' : `${pezzi} prodotti`}
                  </Text>
                  <Heading level={2}>{euro(totale)}</Heading>
                </HStack>
                <Button label={menu.pagamento === 'online' ? 'Vai al pagamento' : "Invia l'ordine"} variant="primary" size="lg" width="100%" isDisabled={pezzi === 0} isLoading={invio} onClick={invia} />
              </VStack>
            </LayoutFooter>
          ) : undefined
        }
      />
    </VStack>
  );
}
