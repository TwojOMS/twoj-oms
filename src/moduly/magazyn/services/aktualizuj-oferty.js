import { cialoPut, porownajPolaWoo } from '../../../domena/aktualizacja-pol-woo.js';
import { kwotaDziesietna } from '../../../domena/cena-kanalu.js';
import { cenaPolska } from '../../../domena/kwoty.js';
import { MODUL_WOO } from '../../../domena/modul-woo.ts';
import { tenSamNumer } from '../../../domena/woo-pola-wspolne.js';
import { cenyReczneKart } from '../../../oms/db/ceny-kanalow.js';
import { kartyPoIdach, produktyKart, zapiszSkuSklepu } from '../../../oms/db/magazyn.js';
import { ustawieniaOfertKonta } from '../../../oms/db/oferty-kanalow.ts';
import { podgladCen } from './ceny-kanalow-podglad.js';
import { createZapisCenKanalow, kluczWiersza, KOMUNIKAT_ZMIANY } from './ceny-kanalow-zapis.js';
import { createPodgladyPodpisane, naChwile, OdmowaPodgladu } from './podglad-podpisany.js';

const CENY_ADMINA = 'ceny wysyła administrator';
const ZMIANA_W_KANALE = 'zmieniło się w kanale — porównaj ponownie';
const ZMIANA_W_SKLEPIE = 'zmieniło się w sklepie — porównaj ponownie';
const BRAK_KLIENTA_WOO = 'brak klienta sklepu';
const TYLKO_ODCZYT_WOO = 'sklep podłączony tylko do odczytu';
// Hamulec konta (oferty_czynne) — mówi, gdzie go zdjąć; ten sam napis rozpoznaje grupa błędów niżej.
const KONTO_NIECZYNNE_WOO =
  'zapis do sklepu wstrzymany w OMS — włącz go w Ustawienia → Integracje → Moje połączenia, przy sklepie → „Zapis z OMS do sklepu”';
const BLOKADY_CEN_WOO = new Set([BRAK_KLIENTA_WOO, TYLKO_ODCZYT_WOO, KONTO_NIECZYNNE_WOO, ZMIANA_W_KANALE]);
const ROZMIAR_PACZKI_CEN_WOO = 100;
const POLA_KARTY = [
  'id',
  'zmieniony_at',
  'sku',
  'marka',
  'szerokosc_mm',
  'wysokosc_mm',
  'glebokosc_mm',
  'waga_g',
  'cena_gr',
];
const wartosc = (v) => (typeof v === 'function' ? v() : v);
const opisBledu = (e) => e?.message || String(e);
const kwota = (gr) => (gr == null ? null : cenaPolska(kwotaDziesietna(gr)));
const zKluczem = (w) => ({ ...w, klucz: `${w.kartaId}|${kluczWiersza(w)}|${w.pole}` });
const klientKanalu = (klienci, kanal) => (Object.hasOwn(klienci, kanal) ? klienci[kanal] : null);

function taSamaRoznica(w, s) {
  return (
    s?.stan === 'roznica' &&
    s.wKanale === w.wKanale &&
    s.staraGr === w.staraGr &&
    JSON.stringify(s.wartosc) === JSON.stringify(w.wartosc)
  );
}

function powodZmiany(w, s, domyslny) {
  // Zachowaj powód bariery SKU z porównania, jeśli odczytany numer się nie zmienił.
  return w.pole === 'sku' && s?.stan === 'wstrzymane' && s.wKanale === w.wKanale ? s.powod : domyslny;
}

async function odczytaj(fn) {
  try {
    return { dane: await fn() };
  } catch (e) {
    return { blad: opisBledu(e) };
  }
}

async function odczytajJednostki(klient) {
  const [wymiary, waga] = await Promise.all([
    klient.ustawienieSklepu('woocommerce_dimension_unit'),
    klient.ustawienieSklepu('woocommerce_weight_unit'),
  ]);
  return { wymiary, waga };
}

async function odczytajProdukt(id, pobierz) {
  const produkt = await pobierz();
  if (String(produkt?.id) !== String(id)) throw new Error('sklep nie zwrócił żądanego produktu');
  if (!Object.hasOwn(produkt, 'sku') || typeof produkt.sku !== 'string')
    throw new Error('sklep nie zwrócił pola SKU w postaci napisu');
  return produkt;
}

function poleWoo(wiersz, karta, powiazanie, etykietaKanalu) {
  const { id, produkt_id, wariant_id, kanal } = powiazanie;
  const wariant = wariant_id && wiersz.pole !== 'marka';
  const doWyboru = wiersz.stan === 'roznica';
  return zKluczem({
    ...wiersz,
    cel: wariant ? `wariant:${produkt_id}/${wariant_id}` : `produkt:${produkt_id}`,
    sciezka: wariant ? `products/${produkt_id}/variations/${wariant_id}` : `products/${produkt_id}`,
    powiazanie: { id, produkt_id, wariant_id, kanal },
    kartaId: karta.id,
    nazwa: karta.nazwa,
    kanal,
    etykietaKanalu,
    uwagi: wiersz.uwagi ?? [],
    doWyboru,
    zaznaczony: doWyboru,
  });
}

function odczytajMetadaneWoo(klient, kanal, jednostkiSklepu) {
  if (!klient) return [];
  return Promise.all([odczytaj(() => klient.pobierzMarki()), odczytaj(() => jednostkiSklepu(klient, kanal))]);
}

async function odczytajProduktyWoo(klient, powiazania) {
  const odczyty = [];
  for (const [produktId, grupa] of Map.groupBy(powiazania, (p) => p.produkt_id)) {
    const warianty = new Map();
    for (const p of grupa) {
      if (p.wariant_id && klient) {
        warianty.set(
          p,
          await odczytaj(() => odczytajProdukt(p.wariant_id, () => klient.pobierzWariant(produktId, p.wariant_id))),
        );
      }
    }
    // Zmiana marki dotyczy rodzica, więc jego stan pobieramy po odczytach wariantów.
    const rodzic = await odczytaj(() => {
      if (!klient) throw new Error(BRAK_KLIENTA_WOO);
      return odczytajProdukt(produktId, () => klient.pobierzProdukt(produktId));
    });
    for (const p of grupa) odczyty.push({ p, rodzic, produkt: warianty.get(p) ?? rodzic });
  }
  return odczyty;
}

function porownajKanalWoo({ db, kanal, etykieta = kanal, metadane, odczyty, karty }) {
  const [marki, jednostki] = metadane;
  const zajeteSku = db.prepare(`SELECT id, nazwa, sku_sklepu FROM produkty_sklepowe
    WHERE kanal = ? AND zniknal_at IS NULL AND sku_sklepu IS NOT NULL AND trim(sku_sklepu) <> ''`);
  const numery = zajeteSku.all(kanal);
  const wiersze = [];
  for (const { p, rodzic, produkt } of odczyty) {
    const karta = karty.get(p.karta_id);
    const wlasciciel = karta.sku && numery.find((s) => s.id !== p.id && tenSamNumer(s.sku_sklepu, karta.sku));
    const porownanie = porownajPolaWoo({
      karta,
      produkt: p.wariant_id ? { ...produkt.dane, parent_id: Number(p.produkt_id) } : produkt.dane,
      rodzic: p.wariant_id ? rodzic.dane : null,
      jednostki: jednostki?.dane,
      markiSklepu: marki?.dane,
      wlascicielSku: wlasciciel?.nazwa || (wlasciciel ? `#${wlasciciel.id}` : null),
    });
    for (const w of porownanie) {
      const blad =
        produkt.blad ||
        (w.pole === 'marka' ? rodzic.blad || marki?.blad : null) ||
        (['wymiary', 'waga'].includes(w.pole) ? jednostki?.blad : null);
      const powod = `nie udało się odczytać danych ze sklepu: ${blad}`;
      let ocena = w;
      if (blad && w.zKarty) ocena = { ...w, stan: 'wstrzymane', powod };
      else if (blad) ocena = { ...w, uwagi: [powod] };
      wiersze.push(poleWoo(ocena, karta, p, etykieta));
    }
  }
  // Przy kilku wariantach tej samej karty marka ma jeden wiersz i jeden adres zapisu.
  const poKluczu = new Map();
  for (const w of wiersze) {
    const poprzedni = poKluczu.get(w.klucz);
    // Jeżeli odczyty wariantów dały różne oceny, wstrzymanie ma pierwszeństwo.
    if (!poprzedni || w.stan === 'wstrzymane') poKluczu.set(w.klucz, w);
  }
  return [...poKluczu.values()];
}

function dopasujCene(w, stan, karty) {
  const nowaGr = stan === 'bez_zmian' ? w.staraGr : w.nowaGr;
  return zKluczem({
    ...w,
    nazwa: karty.get(w.kartaId)?.nazwa ?? w.nazwa,
    pole: 'cena',
    stan,
    nowaGr,
    wKanale: kwota(w.staraGr),
    zKarty: kwota(nowaGr),
    uwagi: w.uwagi ?? [],
    doWyboru: w.doWyboru === true,
    zaznaczony: w.zaznaczony === true,
  });
}

function migawkaKart(db, karty) {
  const reczne = cenyReczneKart(db, [...karty.keys()]);
  return JSON.stringify(
    [...karty.values()]
      .sort((a, b) => a.id - b.id)
      .map((k) => [...POLA_KARTY.map((pole) => k[pole]), [...(reczne.get(k.id) ?? [])].sort()]),
  );
}

function powodBlokadyWoo(db, kanal, klient) {
  if (!klient) return BRAK_KLIENTA_WOO;
  const tylkoOdczyt = typeof klient.tylkoOdczyt === 'function' ? klient.tylkoOdczyt() : klient.tylkoOdczyt;
  if (tylkoOdczyt) return TYLKO_ODCZYT_WOO;
  return ustawieniaOfertKonta(db, kanal).czynne ? null : KONTO_NIECZYNNE_WOO;
}

export function createAktualizacjaOfert({
  db,
  definicje,
  klienci,
  teraz = () => new Date(),
  sekret,
  zapiszZmianePola,
  jednostkiSklepu = odczytajJednostki,
  blokujPromocjeWoo = true,
}) {
  const podpisy = createPodgladyPodpisane({ teraz, sekret });
  const zapisCen = createZapisCenKanalow({
    db,
    definicje,
    klienci: () => {
      const aktualni = { ...wartosc(klienci) };
      for (const { klucz: kanal, typ } of wartosc(definicje)) {
        const klient = klientKanalu(aktualni, kanal);
        if (typ !== MODUL_WOO.typ || !klient?.zapiszCenyHurtem) continue;
        aktualni[kanal] = {
          ...klient,
          async zapiszCenyHurtem(rodzic, pozycje) {
            const wyniki = [];
            // Każde wywołanie klienta może wysłać tylko jedną paczkę HTTP, aby sprawdzić bramkę przed następną.
            for (let i = 0; i < pozycje.length; i += ROZMIAR_PACZKI_CEN_WOO) {
              const paczka = pozycje.slice(i, i + ROZMIAR_PACZKI_CEN_WOO);
              const biezacy = klientKanalu(wartosc(klienci), kanal);
              const powod = powodBlokadyWoo(db, kanal, biezacy) || (biezacy !== klient ? ZMIANA_W_KANALE : null);
              if (powod) {
                for (const { id } of pozycje.slice(i)) wyniki.push({ id, ok: false, blad: powod });
                break;
              }
              try {
                wyniki.push(...(await klient.zapiszCenyHurtem(rodzic, paczka)));
              } catch (e) {
                for (const { id } of paczka) wyniki.push({ id, ok: false, blad: opisBledu(e) });
              }
            }
            return wyniki;
          },
        };
      }
      return aktualni;
    },
    teraz,
    sekret,
    blokujPromocjeWoo,
  });
  const czytajKarty = (ids) => new Map(kartyPoIdach(db, ids).map((k) => [k.id, k]));

  async function porownanie(ids, karty) {
    const opcje = { definicje: wartosc(definicje), klienci: wartosc(klienci), teraz, blokujPromocjeWoo };
    const ceny = await podgladCen(db, ids, opcje);
    const wszystkie = [
      ...ceny.wiersze.map((w) => dopasujCene(w, 'roznica', karty)),
      ...ceny.bezZmianWiersze.map((w) => dopasujCene(w, 'bez_zmian', karty)),
      ...ceny.pominieteWiersze.map((w) => dopasujCene(w, 'wstrzymane', karty)),
    ];
    const woo = new Map(opcje.definicje.filter((d) => d.typ === MODUL_WOO.typ).map((d) => [d.klucz, d]));
    const produkty = produktyKart(db, ids).filter(
      (p) => p.zniknal_at == null && karty.has(p.karta_id) && woo.has(p.kanal),
    );
    for (const [kanal, powiazania] of Map.groupBy(produkty, (p) => p.kanal)) {
      const klient = klientKanalu(opcje.klienci, kanal);
      wszystkie.push(
        ...porownajKanalWoo({
          db,
          kanal,
          etykieta: woo.get(kanal).etykieta,
          metadane: await odczytajMetadaneWoo(klient, kanal, jednostkiSklepu),
          odczyty: await odczytajProduktyWoo(klient, powiazania),
          karty,
        }),
      );
    }
    return wszystkie;
  }

  async function porownaj(login, ids, { admin } = {}) {
    const karty = czytajKarty(ids);
    const migawka = migawkaKart(db, karty);
    const wszystkie = await porownanie(ids, karty);
    const roznice = wszystkie.filter((w) => w.stan === 'roznica');
    // Podpis obejmuje także ceny widoczne dla operatora, aby zwrócić powód pominięcia po ich przesłaniu.
    const podpis = podpisy.zapamietaj(login, structuredClone(roznice), { ids: [...ids], migawka, admin });
    return {
      podpis,
      wiersze: roznice.map((w) =>
        w.pole === 'cena' && admin !== true ? { ...w, doWyboru: false, zaznaczony: false, powod: CENY_ADMINA } : w,
      ),
      bezZmian: wszystkie.filter((w) => w.stan === 'bez_zmian'),
      wstrzymane: wszystkie.filter((w) => w.stan === 'wstrzymane'),
    };
  }

  async function wyslijPola(login, pola, karty, wynik) {
    const powiazanie = db.prepare(`SELECT 1 FROM produkty_sklepowe
      WHERE id = ? AND karta_id = ? AND zniknal_at IS NULL`);
    for (const [kanal, kanalu] of Map.groupBy(pola, (w) => w.kanal)) {
      const metadaneKlientow = new Map();
      for (const [sciezka, grupa] of Map.groupBy(kanalu, (w) => w.sciezka)) {
        const klient = klientKanalu(wartosc(klienci), kanal);
        const blokada = powodBlokadyWoo(db, kanal, klient);
        const doWyslania = [];
        for (const w of grupa) {
          if (blokada) wynik.pominiete.push({ ...w, powod: blokada });
          else if (!powiazanie.get(w.powiazanie.id, w.kartaId)) wynik.pominiete.push({ ...w, powod: ZMIANA_W_KANALE });
          else doWyslania.push(w);
        }
        if (!doWyslania.length) continue;
        if (!metadaneKlientow.has(klient)) {
          metadaneKlientow.set(klient, await odczytajMetadaneWoo(klient, kanal, jednostkiSklepu));
        }
        const powiazania = [...new Map(doWyslania.map((w) => [w.powiazanie.id, w])).values()].map((w) => ({
          ...w.powiazanie,
          karta_id: w.kartaId,
        }));
        // Wysyłka cen i wcześniejsze PUT-y mogły zmienić dane odczytane przy zatwierdzeniu.
        const odczyty = await odczytajProduktyWoo(klient, powiazania);
        const klientPrzedPut = klientKanalu(wartosc(klienci), kanal);
        const blokadaPrzedPut = powodBlokadyWoo(db, kanal, klientPrzedPut);
        const aktualne = porownajKanalWoo({
          db,
          kanal,
          metadane: metadaneKlientow.get(klient),
          odczyty,
          karty,
        });
        const swieze = new Map(aktualne.map((w) => [w.klucz, w]));
        const aktualneDoWyslania = doWyslania.filter((w) => {
          const s = swieze.get(w.klucz);
          let powod = blokadaPrzedPut;
          if (!powod && (klientPrzedPut !== klient || !powiazanie.get(w.powiazanie.id, w.kartaId)))
            powod = ZMIANA_W_SKLEPIE;
          if (!powod && !taSamaRoznica(w, s)) powod = powodZmiany(w, s, ZMIANA_W_SKLEPIE);
          if (powod) wynik.pominiete.push({ ...w, powod });
          return !powod;
        });
        const zgodne = [];
        for (const wiersze of Map.groupBy(aktualneDoWyslania, (w) => w.pole).values()) {
          if (new Set(wiersze.map((w) => JSON.stringify(w.wartosc))).size === 1) zgodne.push(...wiersze);
          else
            wynik.pominiete.push(
              ...wiersze.map((w) => ({ ...w, powod: 'wybrane karty mają różne wartości dla tego produktu' })),
            );
        }
        if (!zgodne.length) continue;
        const cialo = cialoPut(zgodne);
        const { blad = null } = await odczytaj(() => klient.zapiszProdukt(sciezka, cialo));
        const stan = blad === null ? 'ok' : 'blad';
        const at = new Date(naChwile(teraz())).toISOString();
        // Lustro odzwierciedla udany PUT także wtedy, gdy transakcja dziennika zostanie wycofana.
        if (stan === 'ok' && cialo.sku) zapiszSkuSklepu(db, zgodne.find((w) => w.pole === 'sku').powiazanie, cialo.sku);
        let uwaga;
        let rozpoczetoDziennik = false;
        try {
          db.exec('BEGIN IMMEDIATE');
          rozpoczetoDziennik = true;
          for (const { kanal, kartaId, cel, pole, wKanale, zKarty } of zgodne) {
            zapiszZmianePola(db, {
              kanal,
              kartaId,
              cel,
              pole,
              stara: wKanale,
              nowa: zKarty,
              kto: login,
              at,
              wynik: stan,
              blad,
            });
          }
          db.exec('COMMIT');
        } catch (e) {
          if (rozpoczetoDziennik && db.isTransaction) db.exec('ROLLBACK');
          // Wynik sklepu jest już faktem, więc awaria dziennika nie może ukryć go przed operatorem.
          uwaga = `${stan === 'ok' ? 'zapisano w sklepie, ale ' : ''}nie zapisano dziennika: ${opisBledu(e)}`;
          console.error('Aktualizacja ofert Woo: nie zapisano dziennika pól');
        }
        (stan === 'ok' ? wynik.zapisane : wynik.bledy).push(
          ...zgodne.map((w) => ({ ...w, wynik: stan, blad, ...(uwaga ? { uwaga } : {}) })),
        );
      }
    }
  }

  async function zatwierdz(login, podpis, klucze, { admin } = {}) {
    const { id, p } = podpisy.sprawdz(login, podpis);
    const wybrane = podpisy.wybierz(p, klucze);
    return podpisy.naRaz(id, async () => {
      const karty = czytajKarty(p.ids);
      const aktualne = await porownanie(p.ids, karty);
      if (migawkaKart(db, czytajKarty(p.ids)) !== p.migawka)
        throw new OdmowaPodgladu('zmiana', 'Dane na karcie zmieniły się — porównaj ponownie');

      const swieze = new Map(aktualne.map((w) => [w.klucz, w]));
      const wynik = { zapisane: [], bledy: [], pominiete: [] };
      const ceny = [];
      const pola = [];
      const kanalyWoo = new Set(
        wartosc(definicje)
          .filter((d) => d.typ === MODUL_WOO.typ)
          .map((d) => d.klucz),
      );
      const aktualniKlienci = wartosc(klienci);
      for (const w of wybrane) {
        if (w.pole === 'cena') {
          const powod =
            admin !== true || p.admin !== true
              ? CENY_ADMINA
              : kanalyWoo.has(w.kanal) && powodBlokadyWoo(db, w.kanal, klientKanalu(aktualniKlienci, w.kanal));
          if (powod) {
            wynik.pominiete.push({ ...w, powod });
            continue;
          }
        }
        const s = swieze.get(w.klucz);
        if (w.pole === 'cena' && s && s.nowaGr !== w.nowaGr) throw new OdmowaPodgladu('zmiana', KOMUNIKAT_ZMIANY);
        if (!taSamaRoznica(w, s)) {
          wynik.pominiete.push({ ...w, powod: powodZmiany(w, s, ZMIANA_W_KANALE) });
        } else if (w.pole === 'cena') ceny.push({ ...s, klucz: kluczWiersza(s) });
        else pola.push(s);
      }
      if (ceny.length) {
        const zapisaneCeny = await zapisCen.wyslij(login, id, ceny);
        for (const [grupa, wiersze] of Object.entries(zapisaneCeny)) {
          for (const w of wiersze) {
            if (grupa === 'bledy' && kanalyWoo.has(w.kanal) && BLOKADY_CEN_WOO.has(w.blad)) {
              const { blad: powod, wynik: stan, ...cena } = w;
              wynik.pominiete.push(dopasujCene({ ...cena, powod }, 'pominiete', karty));
            } else wynik[grupa].push(dopasujCene(w, grupa, karty));
          }
        }
      }
      await wyslijPola(login, pola, karty, wynik);
      return wynik;
    });
  }

  return { porownaj, zatwierdz };
}
