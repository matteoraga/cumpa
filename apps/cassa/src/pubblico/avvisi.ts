/** Suono e vibrazione per "è pronto". Il suono va sbloccato da un tocco (regola dei browser). */
let contesto: AudioContext | null = null;

export function sbloccaSuono(): boolean {
  try {
    contesto ??= new AudioContext();
    void contesto.resume();
    return true;
  } catch {
    return false;
  }
}

export function suonaAvviso() {
  if (!contesto) return;
  const ora = contesto.currentTime;
  // Tre note brevi a salire, come un campanello
  [660, 880, 1320].forEach((frequenza, i) => {
    const osc = contesto!.createOscillator();
    const volume = contesto!.createGain();
    osc.frequency.value = frequenza;
    volume.gain.setValueAtTime(0.0001, ora + i * 0.18);
    volume.gain.exponentialRampToValueAtTime(0.4, ora + i * 0.18 + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, ora + i * 0.18 + 0.16);
    osc.connect(volume).connect(contesto!.destination);
    osc.start(ora + i * 0.18);
    osc.stop(ora + i * 0.18 + 0.17);
  });
}

export function vibra() {
  navigator.vibrate?.([300, 150, 300, 150, 600]);
}

/** Tiene lo schermo acceso finché la pagina è visibile, dove il browser lo permette. */
export async function schermoAcceso(): Promise<boolean> {
  try {
    await navigator.wakeLock?.request('screen');
    return Boolean(navigator.wakeLock);
  } catch {
    return false;
  }
}
