import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export class OdmowaPodgladu extends Error {
  constructor(kod, message) {
    super(message);
    this.name = 'OdmowaPodgladu';
    this.kod = kod;
  }
}

export const naChwile = (t) => (t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t));

export function createPodgladyPodpisane({
  teraz = () => new Date(),
  sekret = randomBytes(32),
  czasMs = 30 * 60_000,
  maks = 50,
} = {}) {
  const podglady = new Map();
  const wTrakcie = new Set();
  const mac = (login, id, skrot, czas) =>
    createHmac('sha256', sekret)
      .update(JSON.stringify([login, id, skrot, czas]))
      .digest('hex');

  // Zapis cen podaje własny skrót, żeby zachować dotychczasową treść podpisu.
  function zapamietaj(
    login,
    wiersze,
    { skrot = createHash('sha256').update(JSON.stringify(wiersze)).digest('hex'), ...dodatki } = {},
  ) {
    const czas = naChwile(teraz());
    const id = randomBytes(16).toString('hex');
    for (const [stareId, p] of podglady) if (czas - p.czas > czasMs) podglady.delete(stareId);
    podglady.set(id, { ...dodatki, login, wiersze, skrot, czas });
    while (podglady.size > Math.max(0, maks)) podglady.delete(podglady.keys().next().value);
    return `${id}.${czas}.${mac(login, id, skrot, czas)}`;
  }

  function sprawdz(login, podpis) {
    const [id, czasTekst, podany, ...reszta] = String(podpis ?? '').split('.');
    const zly = new OdmowaPodgladu('podpis', 'Niepoprawny podpis podglądu — otwórz go ponownie');
    const p = podglady.get(id);
    if (reszta.length || !p || !/^\d+$/.test(czasTekst ?? '') || !/^[0-9a-f]{64}$/.test(podany ?? '')) throw zly;
    const czas = Number(czasTekst);
    const oczekiwany = mac(p.login, id, p.skrot, czas);
    if (p.login !== login || p.czas !== czas || !timingSafeEqual(Buffer.from(podany), Buffer.from(oczekiwany)))
      throw zly;
    const now = naChwile(teraz());
    if (!(now >= czas && now - czas <= czasMs))
      throw new OdmowaPodgladu('wygasl', 'Podgląd wygasł — otwórz go ponownie');
    return { id, p };
  }

  function wybierz(p, klucze) {
    const wybor = new Set(Array.isArray(klucze) ? klucze.map(String) : []);
    const wPodgladzie = new Map(p.wiersze.map((w) => [w.klucz, w]));
    const wybrane = [...wybor].map((k) => wPodgladzie.get(k));
    if (!wybrane.length || wybrane.some((w) => !w?.doWyboru))
      throw new OdmowaPodgladu('wybor', 'Zaznacz wiersze z tego podglądu');
    return wybrane;
  }

  async function naRaz(id, fn) {
    if (wTrakcie.has(id)) throw new OdmowaPodgladu('trwa', 'Ten podgląd jest już zatwierdzany — poczekaj na wynik');
    wTrakcie.add(id);
    try {
      return await fn();
    } finally {
      wTrakcie.delete(id);
    }
  }

  return { zapamietaj, sprawdz, wybierz, naRaz };
}
