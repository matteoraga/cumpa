import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { VStack, HStack } from '@astryxdesign/core/Stack';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Table, pixel, proportional } from '@astryxdesign/core/Table';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { Dialog } from '@astryxdesign/core/Dialog';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { CheckboxList, CheckboxListItem } from '@astryxdesign/core/CheckboxList';
import { Grid } from '@astryxdesign/core/Grid';
import { Card } from '@astryxdesign/core/Card';
import { Qr } from './Qr.tsx';
import {
  api,
  centesimi,
  COLORI,
  euro,
  NOMI_COLORI,
  type CategoriaGestione,
  type Colore,
  type Evento,
  type ProdottoGestione,
  type Report,
  type DatiStampante,
  type Stampante,
  type Ruolo,
  type UtenteGestione,
} from './api.ts';

type Sezione = 'eventi' | 'menu' | 'stampanti' | 'utenti' | 'report';
const NOMI_RUOLI: Record<Ruolo, string> = { admin: 'Amministratore', cassa: 'Cassa', cucina: 'Cucina' };
const OPZIONI_RUOLI = (Object.keys(NOMI_RUOLI) as Ruolo[]).map((r) => ({ value: r, label: NOMI_RUOLI[r] }));
const OPZIONI_COLORI = COLORI.map((c) => ({ value: c, label: NOMI_COLORI[c] }));
const oggi = () => new Date().toISOString().slice(0, 10);
const dataLeggibile = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });

/** Esegue un'azione e mostra l'errore in un banner; ricarica i dati alla fine. */
function useAzione(ricarica: () => Promise<void>) {
  const [errore, setErrore] = useState<string | null>(null);
  const esegui = useCallback(
    async (fn: () => Promise<unknown>) => {
      setErrore(null);
      try {
        await fn();
        return true;
      } catch (e) {
        setErrore((e as Error).message);
        return false;
      } finally {
        await ricarica().catch(() => undefined);
      }
    },
    [ricarica],
  );
  const banner = errore ? <Banner status="error" title={errore} onDismiss={() => setErrore(null)} /> : null;
  return { esegui, banner };
}

/** Pannello di gestione: eventi, menu, utenti, report. Solo per l'amministratore. */
export function Gestione({ onCambioEvento, urlPubblico, haSatispay }: { onCambioEvento: () => void; urlPubblico: string; haSatispay: boolean }) {
  const [sezione, setSezione] = useState<Sezione>('eventi');
  return (
    <VStack gap={4} padding={4}>
      <TabList value={sezione} onChange={(v) => setSezione(v as Sezione)}>
        <Tab value="eventi" label="Eventi" />
        <Tab value="menu" label="Menu" />
        <Tab value="stampanti" label="Stampanti" />
        <Tab value="utenti" label="Utenti" />
        <Tab value="report" label="Incassi" />
      </TabList>
      {sezione === 'eventi' && <Eventi onCambioEvento={onCambioEvento} urlPubblico={urlPubblico} haSatispay={haSatispay} />}
      {sezione === 'menu' && <Menu />}
      {sezione === 'stampanti' && <Stampanti />}
      {sezione === 'utenti' && <Utenti />}
      {sezione === 'report' && <Incassi />}
    </VStack>
  );
}

// ── Eventi ──────────────────────────────────────────────────────────────

function Eventi({ onCambioEvento, urlPubblico, haSatispay }: { onCambioEvento: () => void; urlPubblico: string; haSatispay: boolean }) {
  const [eventi, setEventi] = useState<Evento[]>([]);
  const [nuovo, setNuovo] = useState(false);
  const [qr, setQr] = useState(false);
  const [tavolo, setTavolo] = useState('');
  const ricarica = useCallback(async () => setEventi(await api.eventi()), []);
  const { esegui, banner } = useAzione(ricarica);
  useEffect(() => {
    void ricarica();
  }, [ricarica]);

  const cambia = async (fn: () => Promise<unknown>) => {
    await esegui(fn);
    onCambioEvento();
  };

  return (
    <VStack gap={3}>
      {banner}
      <HStack hAlign="between" vAlign="center">
        <Text color="secondary">La cassa vende solo durante l'evento attivo. Gli incassi restano separati per evento.</Text>
        <Button label="Nuovo evento" variant="primary" onClick={() => setNuovo(true)} />
      </HStack>
      <Table
        data={eventi}
        idKey="id"
        columns={[
          { key: 'nome', header: 'Evento', width: proportional(2) },
          { key: 'data', header: 'Data', width: pixel(170), renderCell: (e: Evento) => dataLeggibile(e.data) },
          {
            key: 'attivo',
            header: 'Stato',
            renderCell: (e: Evento) => (e.attivo ? <Badge variant="success" label="Attivo" /> : <Text color="secondary">Chiuso</Text>),
          },
          {
            key: 'telefono',
            header: 'Ordini dal telefono',
            width: pixel(360),
            renderCell: (e: Evento) =>
              e.attivo ? (
                <HStack gap={3} vAlign="center">
                  <Selector
                    label={`Ordini dal telefono per ${e.nome}`}
                    isLabelHidden
                    size="sm"
                    width={190}
                    options={[
                      { value: 'chiusi', label: 'Chiusi' },
                      { value: 'cassa', label: 'Paga alla cassa' },
                      { value: 'online', label: 'Solo Satispay', disabled: !haSatispay, description: haSatispay ? undefined : 'Satispay non è collegato' },
                    ]}
                    value={!e.ordiniTelefono ? 'chiusi' : (e.telefonoPagamento ?? 'cassa')}
                    onChange={(v) =>
                      v && cambia(() => api.telefono(e.id, v === 'chiusi' ? { ordiniTelefono: false } : { ordiniTelefono: true, telefonoPagamento: v as 'cassa' | 'online' }))
                    }
                  />
                  {e.ordiniTelefono && <Button label="QR per ordinare" size="sm" onClick={() => setQr(true)} />}
                </HStack>
              ) : (
                <Text color="secondary">—</Text>
              ),
          },
          {
            key: 'azioni',
            header: '',
            align: 'end',
            width: pixel(160),
            renderCell: (e: Evento) =>
              e.attivo ? (
                <Button label={`Chiudi ${e.nome}`} size="sm" onClick={() => cambia(() => api.disattivaEvento(e.id))}>
                  Chiudi
                </Button>
              ) : (
                <Button label={`Attiva ${e.nome}`} size="sm" onClick={() => cambia(() => api.attivaEvento(e.id))}>
                  Attiva
                </Button>
              ),
          },
        ]}
      />
      {eventi.length === 0 && <Text color="secondary">Nessun evento: creane uno per iniziare a vendere.</Text>}
      <Dialog isOpen={qr} onOpenChange={setQr} width={400} padding={6}>
        <VStack gap={3} hAlign="center">
          <Heading level={2}>QR per ordinare</Heading>
          <Text color="secondary">Stampalo e mettilo all'ingresso o sui tavoli: il cliente sceglie dal telefono e paga come hai scelto per l'evento.</Text>
          <Qr testo={indirizzoOrdina(urlPubblico, tavolo)} etichetta="QR della pagina per ordinare" />
          <Text>{indirizzoOrdina(urlPubblico, tavolo)}</Text>
          <TextInput
            label="Tavolo"
            description="Per un QR diverso su ogni tavolo: la cassa vede da dove arriva l'ordine."
            value={tavolo}
            onChange={(v) => setTavolo(v.slice(0, 20))}
            isOptional
          />
          {RETE_LOCALE.test(urlPubblico) && (
            <Banner
              status="warning"
              title="Indirizzo della rete locale"
              description="Funziona solo per chi è collegato al Wi-Fi della festa. Per i telefoni con internet serve un indirizzo pubblico (CUMPA_URL_PUBBLICO)."
            />
          )}
          <Button label="Chiudi" variant="primary" width="100%" onClick={() => setQr(false)} />
        </VStack>
      </Dialog>
      <FinestraEvento
        isOpen={nuovo}
        onClose={() => setNuovo(false)}
        onSalva={(nome, data, attiva) =>
          cambia(async () => {
            const e = await api.creaEvento(nome, data);
            if (attiva) await api.attivaEvento(e.id);
            setNuovo(false);
          })
        }
      />
    </VStack>
  );
}

const RETE_LOCALE = /^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const indirizzoOrdina = (base: string, tavolo: string) => `${base}/ordina${tavolo.trim() ? `?tavolo=${encodeURIComponent(tavolo.trim())}` : ''}`;

function FinestraEvento(props: { isOpen: boolean; onClose: () => void; onSalva: (nome: string, data: string, attiva: boolean) => void }) {
  const [nome, setNome] = useState('');
  const [data, setData] = useState(oggi);
  const [attiva, setAttiva] = useState(true);
  const dataValida = /^\d{4}-\d{2}-\d{2}$/.test(data);
  return (
    <Modulo
      titolo="Nuovo evento"
      isOpen={props.isOpen}
      onClose={props.onClose}
      isValido={nome.trim() !== '' && dataValida}
      onInvia={() => props.onSalva(nome.trim(), data, attiva)}
    >
      <TextInput label="Nome" value={nome} onChange={setNome} placeholder="Festa di San Rocco" isRequired />
      <TextInput
        label="Data"
        value={data}
        onChange={setData}
        description="Nel formato AAAA-MM-GG"
        status={dataValida ? undefined : { type: 'error', message: 'Esempio: 2027-08-16' }}
        isRequired
      />
      <Switch label="Attivalo subito" description="L'evento attivo di prima viene chiuso" value={attiva} onChange={setAttiva} />
    </Modulo>
  );
}

// ── Menu ────────────────────────────────────────────────────────────────

type FinestraMenu = { tipo: 'categoria'; categoria?: CategoriaGestione } | { tipo: 'prodotto'; categoriaId: string; prodotto?: ProdottoGestione } | null;

function Menu() {
  const [categorie, setCategorie] = useState<CategoriaGestione[]>([]);
  const [stampanti, setStampanti] = useState<Stampante[]>([]);
  const [finestra, setFinestra] = useState<FinestraMenu>(null);
  const ricarica = useCallback(async () => {
    const [m, st] = await Promise.all([api.menuCompleto(), api.stampanti()]);
    setCategorie(m.categorie);
    setStampanti(st);
  }, []);
  const stampaDi = (c: CategoriaGestione) => {
    const s = stampanti.find((x) => x.id === c.stampanteId && x.attiva) ?? stampanti.find((x) => x.predefinita && x.attiva);
    return s ? `Stampa: ${s.nome}` : stampanti.length ? 'Non stampa' : null;
  };
  const { esegui, banner } = useAzione(ricarica);
  useEffect(() => {
    void ricarica();
  }, [ricarica]);

  return (
    <VStack gap={5}>
      {banner}
      <HStack hAlign="between" vAlign="center">
        <Text color="secondary">Quello che spegni qui sparisce dalla cassa, ma resta negli incassi passati.</Text>
        <Button label="Nuova categoria" variant="primary" onClick={() => setFinestra({ tipo: 'categoria' })} />
      </HStack>
      {categorie.map((c) => (
        <VStack key={c.id} gap={2}>
          <HStack hAlign="between" vAlign="center" gap={3}>
            <HStack gap={3} vAlign="center">
              <Heading level={2}>{c.nome}</Heading>
              {c.inCucina && <Badge variant="info" label="Va in cucina" />}
              {stampaDi(c) && <Text color="secondary">{stampaDi(c)}</Text>}
            </HStack>
            <HStack gap={2} vAlign="center">
              <Switch label="In vendita" size="sm" value={c.attiva} onChange={(v) => esegui(() => api.aggiornaCategoria(c.id, { attiva: v }))} />
              <Button label={`Modifica ${c.nome}`} size="sm" variant="ghost" onClick={() => setFinestra({ tipo: 'categoria', categoria: c })}>
                Modifica
              </Button>
              <Button label={`Aggiungi prodotto a ${c.nome}`} size="sm" onClick={() => setFinestra({ tipo: 'prodotto', categoriaId: c.id })}>
                Aggiungi prodotto
              </Button>
            </HStack>
          </HStack>
          {c.prodotti.length === 0 ? (
            <Text color="secondary">Nessun prodotto.</Text>
          ) : (
            <Table
              data={c.prodotti}
              idKey="id"
              density="compact"
              columns={[
                {
                  key: 'nome',
                  header: 'Prodotto',
                  width: proportional(2),
                  renderCell: (p: ProdottoGestione) => (
                    <HStack gap={2} vAlign="center">
                      <Badge variant={p.colore === 'gray' ? 'neutral' : p.colore} label={NOMI_COLORI[p.colore]} />
                      <Text>{p.nome}</Text>
                    </HStack>
                  ),
                },
                { key: 'prezzoCent', header: 'Prezzo', align: 'end', renderCell: (p: ProdottoGestione) => euro(p.prezzoCent) },
                {
                  key: 'attivo',
                  header: 'In vendita',
                  renderCell: (p: ProdottoGestione) => (
                    <Switch label={`${p.nome} in vendita`} isLabelHidden size="sm" value={p.attivo} onChange={(v) => esegui(() => api.aggiornaProdotto(p.id, { attivo: v }))} />
                  ),
                },
                {
                  key: 'esaurito',
                  header: 'Esaurito',
                  renderCell: (p: ProdottoGestione) => (
                    <Switch label={`${p.nome} esaurito`} isLabelHidden size="sm" value={p.esaurito} onChange={(v) => esegui(() => api.aggiornaProdotto(p.id, { esaurito: v }))} />
                  ),
                },
                {
                  key: 'azioni',
                  header: '',
                  align: 'end',
                  width: pixel(110),
                  renderCell: (p: ProdottoGestione) => (
                    <Button label={`Modifica ${p.nome}`} size="sm" variant="ghost" onClick={() => setFinestra({ tipo: 'prodotto', categoriaId: c.id, prodotto: p })}>
                      Modifica
                    </Button>
                  ),
                },
              ]}
            />
          )}
        </VStack>
      ))}
      {finestra?.tipo === 'categoria' && (
        <FinestraCategoria
          categoria={finestra.categoria}
          stampanti={stampanti}
          onClose={() => setFinestra(null)}
          onSalva={async (dati) => {
            const ok = await esegui(() => (finestra.categoria ? api.aggiornaCategoria(finestra.categoria.id, dati) : api.creaCategoria(dati)));
            if (ok) setFinestra(null);
          }}
        />
      )}
      {finestra?.tipo === 'prodotto' && (
        <FinestraProdotto
          prodotto={finestra.prodotto}
          onClose={() => setFinestra(null)}
          onSalva={async (dati) => {
            const ok = await esegui(() =>
              finestra.prodotto ? api.aggiornaProdotto(finestra.prodotto.id, dati) : api.creaProdotto({ ...dati, categoriaId: finestra.categoriaId }),
            );
            if (ok) setFinestra(null);
          }}
        />
      )}
    </VStack>
  );
}

const PREDEFINITA = '__predefinita__';

function FinestraCategoria(props: {
  categoria?: CategoriaGestione;
  stampanti: Stampante[];
  onClose: () => void;
  onSalva: (dati: { nome: string; inCucina: boolean; stampanteId: string | null }) => void;
}) {
  const [nome, setNome] = useState(props.categoria?.nome ?? '');
  const [inCucina, setInCucina] = useState(props.categoria?.inCucina ?? false);
  const [stampa, setStampa] = useState(props.categoria?.stampanteId ?? PREDEFINITA);
  const predefinita = props.stampanti.find((x) => x.predefinita);
  return (
    <Modulo
      titolo={props.categoria ? `Modifica ${props.categoria.nome}` : 'Nuova categoria'}
      isOpen
      onClose={props.onClose}
      isValido={nome.trim() !== ''}
      onInvia={() => props.onSalva({ nome: nome.trim(), inCucina, stampanteId: stampa === PREDEFINITA ? null : stampa })}
    >
      <TextInput label="Nome" value={nome} onChange={setNome} placeholder="Pizze" isRequired />
      <Switch label="Va in cucina" description="Ogni pezzo compare nella schermata della cucina" value={inCucina} onChange={setInCucina} />
      {props.stampanti.length > 0 && (
        <Selector
          label="Stampa le comande su"
          options={[
            { value: PREDEFINITA, label: predefinita ? `Stampante predefinita (${predefinita.nome})` : 'Stampante predefinita' },
            ...props.stampanti.map((x) => ({ value: x.id, label: x.nome })),
          ]}
          value={stampa}
          onChange={(v) => v && setStampa(v)}
        />
      )}
    </Modulo>
  );
}

function FinestraProdotto(props: {
  prodotto?: ProdottoGestione;
  onClose: () => void;
  onSalva: (dati: { nome: string; prezzoCent: number; colore: Colore }) => void;
}) {
  const [nome, setNome] = useState(props.prodotto?.nome ?? '');
  const [prezzo, setPrezzo] = useState(props.prodotto ? (props.prodotto.prezzoCent / 100).toFixed(2).replace('.', ',') : '');
  const [colore, setColore] = useState<Colore>(props.prodotto?.colore ?? 'gray');
  const cent = centesimi(prezzo);
  return (
    <Modulo
      titolo={props.prodotto ? `Modifica ${props.prodotto.nome}` : 'Nuovo prodotto'}
      isOpen
      onClose={props.onClose}
      isValido={nome.trim() !== '' && cent !== null}
      onInvia={() => cent !== null && props.onSalva({ nome: nome.trim(), prezzoCent: cent, colore })}
    >
      <TextInput label="Nome" value={nome} onChange={setNome} isRequired />
      <TextInput
        label="Prezzo in euro"
        value={prezzo}
        onChange={setPrezzo}
        placeholder="4,50"
        status={prezzo && cent === null ? { type: 'error', message: 'Scrivi un importo, per esempio 4,50' } : undefined}
        isRequired
      />
      <Selector label="Colore del tasto" options={OPZIONI_COLORI} value={colore} onChange={(v) => v && setColore(v as Colore)} />
    </Modulo>
  );
}

// ── Stampanti ───────────────────────────────────────────────────────────

const CARTE = [
  { value: '32', label: '58 mm (32 caratteri)' },
  { value: '42', label: '80 mm, carattere grande (42)' },
  { value: '48', label: '80 mm (48 caratteri)' },
];
const ora = (iso: string) => new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });

function Stampanti() {
  const [stampanti, setStampanti] = useState<Stampante[]>([]);
  const [finestra, setFinestra] = useState<{ stampante?: Stampante } | null>(null);
  const [avviso, setAvviso] = useState<string | null>(null);
  const ricarica = useCallback(async () => setStampanti(await api.stampanti()), []);
  const { esegui, banner } = useAzione(ricarica);
  useEffect(() => {
    void ricarica();
    // Lo stato delle stampanti cambia da solo (errori, coda): si aggiorna spesso
    const timer = setInterval(() => void ricarica().catch(() => undefined), 3_000);
    return () => clearInterval(timer);
  }, [ricarica]);

  return (
    <VStack gap={3}>
      {banner}
      {avviso && <Banner status="success" title={avviso} onDismiss={() => setAvviso(null)} />}
      <HStack hAlign="between" vAlign="center" gap={3}>
        <Text color="secondary">
          Ogni ordine stampa un foglio per stampante. Le categorie senza una stampante propria usano la predefinita.
        </Text>
        <Button label="Nuova stampante" variant="primary" onClick={() => setFinestra({})} />
      </HStack>
      {stampanti.length === 0 ? (
        <Text color="secondary">Nessuna stampante: gli ordini non stampano comande.</Text>
      ) : (
        <Table
          data={stampanti}
          idKey="id"
          columns={[
            {
              key: 'nome',
              header: 'Stampante',
              renderCell: (x: Stampante) => (
                <HStack gap={2} vAlign="center">
                  <Text weight="semibold">{x.nome}</Text>
                  {x.predefinita && <Badge variant="info" label="Predefinita" />}
                </HStack>
              ),
            },
            { key: 'indirizzo', header: 'Collegamento', renderCell: (x: Stampante) => (x.indirizzo === 'prova' ? 'Prova (file su disco)' : x.indirizzo.toUpperCase() === 'USB' ? 'USB' : x.indirizzo) },
            {
              key: 'stato',
              header: 'Stato',
              width: proportional(2),
              renderCell: (x: Stampante) =>
                !x.attiva ? (
                  <Text color="secondary">Spenta</Text>
                ) : x.ultimoErrore ? (
                  <VStack gap={0.5}>
                    <Badge variant="error" label={`Errore${x.inCoda ? `, ${x.inCoda} in coda` : ''}`} />
                    <Text color="secondary">{x.ultimoErrore}</Text>
                  </VStack>
                ) : x.inCoda ? (
                  <Badge variant="warning" label={`${x.inCoda} in coda`} />
                ) : (
                  <Text color="secondary">{x.ultimaStampaAt ? `Pronta, ultima stampa alle ${ora(x.ultimaStampaAt)}` : 'Pronta'}</Text>
                ),
            },
            {
              key: 'attiva',
              header: 'Accesa',
              renderCell: (x: Stampante) => (
                <Switch label={`${x.nome} accesa`} isLabelHidden size="sm" value={x.attiva} onChange={(v) => esegui(() => api.aggiornaStampante(x.id, { attiva: v }))} />
              ),
            },
            {
              key: 'azioni',
              header: '',
              align: 'end',
              width: pixel(320),
              renderCell: (x: Stampante) => (
                <HStack gap={1} hAlign="end">
                  {x.inCoda > 0 && (
                    <Button
                      label={`Svuota la coda di ${x.nome}`}
                      size="sm"
                      variant="ghost"
                      onClick={() => esegui(async () => setAvviso(`${(await api.svuotaCoda(x.id)).tolte} comande tolte dalla coda di ${x.nome}`))}
                    >
                      Svuota coda
                    </Button>
                  )}
                  <Button label={`Stampa una prova su ${x.nome}`} size="sm" onClick={() => esegui(async () => {
                    await api.provaStampante(x.id);
                    setAvviso(`Foglio di prova inviato a ${x.nome}`);
                  })}>
                    Prova
                  </Button>
                  <Button label={`Modifica ${x.nome}`} size="sm" variant="ghost" onClick={() => setFinestra({ stampante: x })}>
                    Modifica
                  </Button>
                </HStack>
              ),
            },
          ]}
        />
      )}
      {finestra && (
        <FinestraStampante
          stampante={finestra.stampante}
          onClose={() => setFinestra(null)}
          onSalva={async (dati) => {
            const ok = await esegui(() => (finestra.stampante ? api.aggiornaStampante(finestra.stampante.id, dati) : api.creaStampante(dati)));
            if (ok) setFinestra(null);
          }}
        />
      )}
    </VStack>
  );
}

function FinestraStampante(props: { stampante?: Stampante; onClose: () => void; onSalva: (dati: DatiStampante) => void }) {
  const [nome, setNome] = useState(props.stampante?.nome ?? '');
  const [indirizzo, setIndirizzo] = useState(props.stampante?.indirizzo ?? 'usb');
  const [colonne, setColonne] = useState(String(props.stampante?.colonne ?? 32));
  const [taglio, setTaglio] = useState(props.stampante?.taglio ?? true);
  const [predefinita, setPredefinita] = useState(props.stampante?.predefinita ?? false);
  return (
    <Modulo
      titolo={props.stampante ? `Modifica ${props.stampante.nome}` : 'Nuova stampante'}
      isOpen
      onClose={props.onClose}
      isValido={nome.trim() !== '' && indirizzo.trim() !== ''}
      onInvia={() => props.onSalva({ nome: nome.trim(), indirizzo: indirizzo.trim(), colonne: Number(colonne), taglio, predefinita })}
    >
      <TextInput label="Nome" value={nome} onChange={setNome} placeholder="Bar" description="Esce in grande sulla comanda quando l'ordine va su più stampanti" isRequired />
      <TextInput
        label="Collegamento"
        value={indirizzo}
        onChange={setIndirizzo}
        description="usb per quella attaccata al Raspberry, l’IP per una di rete (192.168.1.50), prova per salvare i fogli su disco"
        isRequired
      />
      <Selector label="Carta" options={CARTE.some((c) => c.value === colonne) ? CARTE : [...CARTE, { value: colonne, label: `${colonne} caratteri` }]} value={colonne} onChange={(v) => v && setColonne(v)} />
      <Switch label="Ha la taglierina" description="Senza, si aspettano 4 secondi tra due comande per strapparle" value={taglio} onChange={setTaglio} />
      <Switch label="Predefinita" description="Stampa le categorie che non hanno una stampante propria" value={predefinita} onChange={setPredefinita} />
    </Modulo>
  );
}

// ── Utenti ──────────────────────────────────────────────────────────────

type FinestraUtenti = { tipo: 'nuovo' } | { tipo: 'password'; utente: UtenteGestione } | { tipo: 'categorie'; utente: UtenteGestione } | null;

function Utenti() {
  const [utenti, setUtenti] = useState<UtenteGestione[]>([]);
  const [categorie, setCategorie] = useState<CategoriaGestione[]>([]);
  const [finestra, setFinestra] = useState<FinestraUtenti>(null);
  const ricarica = useCallback(async () => {
    const [u, m] = await Promise.all([api.utenti(), api.menuCompleto()]);
    setUtenti(u);
    setCategorie(m.categorie);
  }, []);
  const { esegui, banner } = useAzione(ricarica);
  useEffect(() => {
    void ricarica();
  }, [ricarica]);

  const nomiCategorie = (ids: string[] | null) =>
    ids ? ids.map((id) => categorie.find((c) => c.id === id)?.nome ?? '?').join(', ') : 'Tutte';
  const chiudiSeOk = (ok: boolean) => ok && setFinestra(null);

  return (
    <VStack gap={3}>
      {banner}
      <HStack hAlign="between" vAlign="center">
        <Text color="secondary">Un utente per postazione: cambiare ruolo, password o disattivarlo chiude le sue sessioni aperte.</Text>
        <Button label="Nuovo utente" variant="primary" onClick={() => setFinestra({ tipo: 'nuovo' })} />
      </HStack>
      <Table
        data={utenti}
        idKey="id"
        columns={[
          { key: 'username', header: 'Utente' },
          {
            key: 'ruolo',
            header: 'Ruolo',
            renderCell: (u: UtenteGestione) => (
              <Selector
                label={`Ruolo di ${u.username}`}
                isLabelHidden
                size="sm"
                options={OPZIONI_RUOLI}
                value={u.ruolo}
                onChange={(v) => v && v !== u.ruolo && esegui(() => api.aggiornaUtente(u.id, { ruolo: v as Ruolo }))}
              />
            ),
          },
          {
            key: 'categorieCassa',
            header: 'Può vendere',
            width: proportional(2),
            renderCell: (u: UtenteGestione) =>
              u.ruolo === 'cassa' ? (
                <HStack gap={2} vAlign="center">
                  <Text>{nomiCategorie(u.categorieCassa)}</Text>
                  <Button label={`Scegli cosa vende ${u.username}`} size="sm" variant="ghost" onClick={() => setFinestra({ tipo: 'categorie', utente: u })}>
                    Cambia
                  </Button>
                </HStack>
              ) : (
                <Text color="secondary">—</Text>
              ),
          },
          {
            key: 'attivo',
            header: 'Attivo',
            renderCell: (u: UtenteGestione) => (
              <Switch label={`${u.username} attivo`} isLabelHidden size="sm" value={u.attivo} onChange={(v) => esegui(() => api.aggiornaUtente(u.id, { attivo: v }))} />
            ),
          },
          {
            key: 'azioni',
            header: '',
            align: 'end',
            width: pixel(150),
            renderCell: (u: UtenteGestione) => (
              <Button label={`Nuova password per ${u.username}`} size="sm" variant="ghost" onClick={() => setFinestra({ tipo: 'password', utente: u })}>
                Nuova password
              </Button>
            ),
          },
        ]}
      />
      {finestra?.tipo === 'nuovo' && (
        <FinestraNuovoUtente
          categorie={categorie}
          onClose={() => setFinestra(null)}
          onSalva={async (dati) => chiudiSeOk(await esegui(() => api.creaUtente(dati)))}
        />
      )}
      {finestra?.tipo === 'password' && (
        <FinestraPassword
          utente={finestra.utente}
          onClose={() => setFinestra(null)}
          onSalva={async (password) => chiudiSeOk(await esegui(() => api.aggiornaUtente(finestra.utente.id, { password })))}
        />
      )}
      {finestra?.tipo === 'categorie' && (
        <FinestraCategorieCassa
          utente={finestra.utente}
          categorie={categorie}
          onClose={() => setFinestra(null)}
          onSalva={async (ids) => chiudiSeOk(await esegui(() => api.aggiornaUtente(finestra.utente.id, { categorieCassa: ids })))}
        />
      )}
    </VStack>
  );
}

function SceltaCategorie(props: { categorie: CategoriaGestione[]; value: string[]; onChange: (ids: string[]) => void }) {
  return (
    <CheckboxList label="Categorie che può vendere" description="Nessuna spuntata = tutte" value={props.value} onChange={props.onChange}>
      {props.categorie.map((c) => (
        <CheckboxListItem key={c.id} value={c.id} label={c.nome} />
      ))}
    </CheckboxList>
  );
}

function FinestraNuovoUtente(props: {
  categorie: CategoriaGestione[];
  onClose: () => void;
  onSalva: (dati: { username: string; password: string; ruolo: Ruolo; categorieCassa: string[] | null }) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [ruolo, setRuolo] = useState<Ruolo>('cassa');
  const [scelte, setScelte] = useState<string[]>([]);
  const corta = password.length > 0 && password.length < 10;
  return (
    <Modulo
      titolo="Nuovo utente"
      isOpen
      onClose={props.onClose}
      isValido={username.trim().length >= 3 && password.length >= 10}
      onInvia={() => props.onSalva({ username: username.trim(), password, ruolo, categorieCassa: ruolo === 'cassa' && scelte.length ? scelte : null })}
    >
      <TextInput label="Nome utente" value={username} onChange={setUsername} placeholder="cassa-bar" description="Da 3 a 40 caratteri, senza spazi" isRequired />
      <TextInput
        label="Password"
        type="password"
        value={password}
        onChange={setPassword}
        status={corta ? { type: 'error', message: 'Almeno 10 caratteri' } : undefined}
        isRequired
      />
      <Selector label="Ruolo" options={OPZIONI_RUOLI} value={ruolo} onChange={(v) => v && setRuolo(v as Ruolo)} />
      {ruolo === 'cassa' && <SceltaCategorie categorie={props.categorie} value={scelte} onChange={setScelte} />}
    </Modulo>
  );
}

function FinestraPassword(props: { utente: UtenteGestione; onClose: () => void; onSalva: (password: string) => void }) {
  const [password, setPassword] = useState('');
  const corta = password.length > 0 && password.length < 10;
  return (
    <Modulo titolo={`Nuova password per ${props.utente.username}`} isOpen onClose={props.onClose} isValido={password.length >= 10} onInvia={() => props.onSalva(password)}>
      <TextInput
        label="Nuova password"
        type="password"
        value={password}
        onChange={setPassword}
        description="Chi è collegato con questo utente dovrà rientrare"
        status={corta ? { type: 'error', message: 'Almeno 10 caratteri' } : undefined}
        isRequired
      />
    </Modulo>
  );
}

function FinestraCategorieCassa(props: { utente: UtenteGestione; categorie: CategoriaGestione[]; onClose: () => void; onSalva: (ids: string[] | null) => void }) {
  const [scelte, setScelte] = useState<string[]>(props.utente.categorieCassa ?? []);
  return (
    <Modulo titolo={`Cosa vende ${props.utente.username}`} isOpen onClose={props.onClose} isValido onInvia={() => props.onSalva(scelte.length ? scelte : null)}>
      <SceltaCategorie categorie={props.categorie} value={scelte} onChange={setScelte} />
    </Modulo>
  );
}

// ── Incassi ─────────────────────────────────────────────────────────────

const NOMI_METODI: Record<string, string> = { contanti: 'Contanti', satispay: 'Satispay', carta: 'Carta', paypal: 'PayPal' };

function Incassi() {
  const [eventi, setEventi] = useState<Evento[]>([]);
  const [scelto, setScelto] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [errore, setErrore] = useState<string | null>(null);

  useEffect(() => {
    api
      .eventi()
      .then((e) => {
        setEventi(e);
        setScelto((e.find((x) => x.attivo) ?? e[0])?.id ?? null);
      })
      .catch((e: Error) => setErrore(e.message));
  }, []);

  const carica = useCallback(async () => {
    if (!scelto) return;
    try {
      setReport(await api.report(scelto));
    } catch (e) {
      setErrore((e as Error).message);
    }
  }, [scelto]);
  useEffect(() => {
    void carica();
  }, [carica]);

  if (eventi.length === 0) return <Text color="secondary">Nessun evento ancora.</Text>;

  return (
    <VStack gap={4}>
      {errore && <Banner status="error" title={errore} onDismiss={() => setErrore(null)} />}
      <HStack gap={3} vAlign="end">
        <Selector
          label="Evento"
          options={eventi.map((e) => ({ value: e.id, label: `${e.nome} · ${dataLeggibile(e.data)}` }))}
          value={scelto ?? undefined}
          onChange={(v) => v && setScelto(v)}
        />
        <Button label="Aggiorna" onClick={carica} />
      </HStack>
      {report && (
        <>
          <Grid columns={{ minWidth: 200 }} gap={3}>
            <Riquadro titolo="Incasso">{euro(report.totaleCent)}</Riquadro>
            <Riquadro titolo="Ordini">{report.ordini}</Riquadro>
            <Riquadro titolo="Scontrino medio">{report.ordini ? euro(Math.round(report.totaleCent / report.ordini)) : '—'}</Riquadro>
          </Grid>
          <Text color="secondary">Gli ordini annullati non sono conteggiati.</Text>
          <Heading level={2}>Per metodo di pagamento</Heading>
          <Table
            data={report.perMetodo}
            idKey="metodo"
            columns={[
              { key: 'metodo', header: 'Metodo', renderCell: (m: Report['perMetodo'][number]) => NOMI_METODI[m.metodo] ?? m.metodo },
              { key: 'ordini', header: 'Ordini', align: 'end' },
              { key: 'totaleCent', header: 'Incasso', align: 'end', renderCell: (m: Report['perMetodo'][number]) => euro(m.totaleCent) },
            ]}
          />
          <Heading level={2}>Per prodotto</Heading>
          <Table
            data={report.perProdotto}
            idKey="nome"
            isStriped
            columns={[
              { key: 'nome', header: 'Prodotto', width: proportional(2) },
              { key: 'pezzi', header: 'Pezzi', align: 'end' },
              { key: 'totaleCent', header: 'Incasso', align: 'end', renderCell: (p: Report['perProdotto'][number]) => euro(p.totaleCent) },
            ]}
          />
        </>
      )}
    </VStack>
  );
}

function Riquadro({ titolo, children }: { titolo: string; children: ReactNode }) {
  return (
    <Card padding={4}>
      <VStack gap={1}>
        <Text color="secondary">{titolo}</Text>
        <Heading level={3} type="display-3">
          {children}
        </Heading>
      </VStack>
    </Card>
  );
}

// ── Finestra con modulo ─────────────────────────────────────────────────

function Modulo(props: { titolo: string; isOpen: boolean; onClose: () => void; isValido: boolean; onInvia: () => void; children: ReactNode }) {
  const invia = (e: FormEvent) => {
    e.preventDefault();
    if (props.isValido) props.onInvia();
  };
  return (
    <Dialog isOpen={props.isOpen} onOpenChange={(aperta) => !aperta && props.onClose()} purpose="form" width={460} padding={6}>
      <form onSubmit={invia}>
        <VStack gap={4}>
          <Heading level={2}>{props.titolo}</Heading>
          {props.children}
          <HStack gap={2} hAlign="end">
            <Button label="Annulla" variant="ghost" onClick={props.onClose} />
            <Button label="Salva" variant="primary" type="submit" isDisabled={!props.isValido} />
          </HStack>
        </VStack>
      </form>
    </Dialog>
  );
}
