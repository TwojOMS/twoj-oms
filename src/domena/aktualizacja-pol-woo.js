import {
  czyWolnoNadpisac,
  dzielnikWymiarow,
  liczbyTeSame,
  napis,
  tenSamNumer,
  wJednostce,
  wymiaryKarty,
  wymiaryTeSame,
} from './woo-pola-wspolne.js';

const DZIELNIKI_WAGI = new Map([
  ['g', 1],
  ['kg', 1000],
]);

function porownanie({ pole, cel = 'produkt', wKanale, zKarty, takieSame, wartosc, powod }) {
  const wiersz = { pole, cel, wKanale, zKarty };
  if (!zKarty) return { ...wiersz, stan: 'wstrzymane', powod: 'karta nie ma wartości' };
  if (powod) return { ...wiersz, stan: 'wstrzymane', powod };
  if (takieSame) return { ...wiersz, stan: 'bez_zmian' };
  return { ...wiersz, stan: 'roznica', wartosc };
}

function porownajSku(karta, produkt, wlascicielSku) {
  const zKarty = napis(karta?.sku);
  const wKanale = napis(produkt?.sku);
  const takieSame = tenSamNumer(wKanale, zKarty);
  return porownanie({
    pole: 'sku',
    wKanale,
    zKarty,
    takieSame,
    wartosc: { sku: zKarty },
    powod: !takieSame && wlascicielSku ? `SKU „${zKarty}” ma już inny produkt w sklepie (${wlascicielSku}).` : null,
  });
}

function porownajMarke(karta, produkt, rodzic, markiSklepu) {
  const wariant = rodzic != null || Number(produkt?.parent_id) > 0;
  const markiProduktu = (wariant ? rodzic : produkt)?.brands ?? [];
  const zKarty = napis(karta?.marka);
  const marka = markiSklepu?.find((wpis) => napis(wpis.name).toLowerCase() === zKarty.toLowerCase());
  const wiersz = {
    pole: 'marka',
    cel: wariant ? 'rodzic' : 'produkt',
    wKanale: markiProduktu
      .map(({ name }) => napis(name))
      .filter(Boolean)
      .join(', '),
    zKarty,
  };

  if (wariant && !rodzic) return porownanie({ ...wiersz, powod: 'brak odczytu rodzica wariantu' });
  if (!marka) return porownanie({ ...wiersz, powod: `sklep nie ma marki »${zKarty}« — dodaj ją w WooCommerce` });
  return porownanie({
    ...wiersz,
    takieSame: markiProduktu.length === 1 && markiProduktu[0].id === marka.id,
    wartosc: { brands: [{ id: marka.id }] },
  });
}

const zJednostka = (tekst, jednostka) => (tekst ? [tekst, napis(jednostka)].filter(Boolean).join(' ') : '');

function opisWymiarow(wymiary, jednostka) {
  const wartosci = [napis(wymiary?.length), napis(wymiary?.width)];
  const glebokosc = napis(wymiary?.height);
  if (glebokosc) wartosci.push(glebokosc);
  return zJednostka(wartosci.some(Boolean) ? wartosci.map((w) => w || '—').join(' × ') : '', jednostka);
}

const nieznanaJednostka = (pole, jednostka) =>
  `nieznana jednostka ${pole} w sklepie${napis(jednostka) ? ` „${napis(jednostka)}”` : ''}`;

function porownajWymiary(karta, produkt, jednostka) {
  const dzielnik = dzielnikWymiarow(jednostka);
  const dimensions = wymiaryKarty(karta, dzielnik ?? 1);
  const wSklepie = produkt?.dimensions;
  return porownanie({
    pole: 'wymiary',
    wKanale: opisWymiarow(wSklepie, jednostka),
    zKarty: opisWymiarow(dimensions, dzielnik ? jednostka : 'mm'),
    powod: dzielnik ? null : nieznanaJednostka('wymiarów', jednostka),
    takieSame: dimensions && wymiaryTeSame(wSklepie, dimensions),
    wartosc: { dimensions },
  });
}

function porownajWage(karta, produkt, jednostka) {
  const dzielnik = DZIELNIKI_WAGI.get(jednostka);
  const gramy = Number(karta?.waga_g);
  const weight = Number.isSafeInteger(gramy) && gramy > 0 ? wJednostce(gramy, dzielnik ?? 1) : '';
  const wSklepie = napis(produkt?.weight);
  return porownanie({
    pole: 'waga',
    wKanale: zJednostka(wSklepie, jednostka),
    zKarty: zJednostka(weight, dzielnik ? jednostka : 'g'),
    powod: dzielnik ? null : nieznanaJednostka('wagi', jednostka),
    takieSame: liczbyTeSame(wSklepie, weight),
    wartosc: { weight },
  });
}

/**
 * Jednostki sklepu to `{ wymiary, waga }`. Dla wariantu `rodzic` to odczyt rodzica z Woo.
 * `wlascicielSku` to opis innego produktu z tego sklepu, który według lustra ma SKU karty.
 */
export function porownajPolaWoo({ karta, produkt, rodzic, jednostki, markiSklepu, wlascicielSku }) {
  const wiersze = [
    porownajSku(karta, produkt, wlascicielSku),
    porownajMarke(karta, produkt, rodzic, markiSklepu),
    porownajWymiary(karta, produkt, jednostki?.wymiary),
    porownajWage(karta, produkt, jednostki?.waga),
  ];
  const { wolno, powod } = czyWolnoNadpisac(karta?.sku, produkt?.sku);
  if (wolno) return wiersze;

  // Rozbieżny numer może oznaczać powiązanie z cudzym produktem, także przy zapisie na rodzicu.
  return wiersze.map(({ wartosc, ...wiersz }) => (wiersz.zKarty ? { ...wiersz, stan: 'wstrzymane', powod } : wiersz));
}

export function cialoPut(wiersze) {
  return Object.assign({}, ...wiersze.filter(({ stan }) => stan === 'roznica').map(({ wartosc }) => wartosc));
}
