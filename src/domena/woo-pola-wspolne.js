// Zapis używa wyłącznie jednostek metrycznych, żeby zachować dokładność wartości z karty.
const PRZELICZNIKI_WYMIAROW = new Map([
  ['mm', 1],
  ['cm', 10],
  ['m', 1000],
]);

export const JEDNOSTKI_WYMIAROW = [...PRZELICZNIKI_WYMIAROW.keys()].join(', ');

export function dzielnikWymiarow(jednostka) {
  return PRZELICZNIKI_WYMIAROW.get(jednostka);
}

// Wymiary i waga karty są całkowite. Z reszty składamy część dziesiętną bez zbędnych zer.
export function wJednostce(liczba, dzielnik) {
  const calosc = Math.trunc(liczba / dzielnik);
  const reszta = liczba % dzielnik;
  if (!reszta) return String(calosc);
  const cyfry = String(dzielnik).length - 1;
  return `${calosc}.${String(reszta).padStart(cyfry, '0').replace(/0+$/u, '')}`;
}

export function wymiaryKarty(karta, dzielnik) {
  const wysokosc = Number(karta?.wysokosc_mm);
  const szerokosc = Number(karta?.szerokosc_mm);
  const glebokosc = Number(karta?.glebokosc_mm);
  // Woo zapisuje parę wysokość/szerokość. Głębokość jest opcjonalna.
  if (!(wysokosc > 0 && szerokosc > 0)) return null;
  // W Woo length odpowiada wysokości karty, a height jej głębokości.
  const dimensions = { length: wJednostce(wysokosc, dzielnik), width: wJednostce(szerokosc, dzielnik) };
  if (glebokosc > 0) dimensions.height = wJednostce(glebokosc, dzielnik);
  return dimensions;
}

export const napis = (x) => String(x ?? '').trim();

/**
 * ⚠️ POROWNANIE NUMEROW NIECZULE NA WIELKOSC LITER. Po stronie WooCommerce „PD10" i „pd10"
 * to jeden numer (porownanie w bazie sklepu nie jest czule), wiec wstrzymanie zapisu na samej
 * roznicy wielkosci liter zablokowaloby wymiary bez zadnego powodu. W druga strone: nasza
 * kolumna `karty.sku` ma `UNIQUE` typu BINARY i o tej roznicy nie wie — dlatego rozstrzyga
 * TO porownanie, a nie baza.
 */
export const tenSamNumer = (a, b) => napis(a).toUpperCase() === napis(b).toUpperCase();

/**
 * Woo oddaje wymiary i wagę napisem („70", „70.0", "").
 * Napis pusty znaczy „sklep nie podał wartości", a nie zero.
 */
function liczbaWoo(x) {
  const s = napis(x);
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function liczbyTeSame(wSklepie, zKarty) {
  return liczbaWoo(wSklepie) === Number(zKarty);
}

export function wymiaryTeSame(wSklepie, nasze) {
  // Porównujemy tylko składowe, które zapisze karta.
  return Object.entries(nasze).every(([pole, wartosc]) => liczbyTeSame(wSklepie?.[pole], wartosc));
}

/**
 * Czy wolno wpisac NASZ numer produktowi, ktory w sklepie ma `wSklepie`.
 *
 * ⚠️⚠️ ROZSTRZYGNIECIE KONTROLERA, SPRAWDZANE TAKZE NA ZYWO. Scenariusz, przed ktorym to
 * broni: lustro z poniedzialku pokazuje puste SKU, we wtorek ktos wpisuje numer w WooCommerce,
 * w srode zapis widzi w lustrze pustke i nadpisuje TOZSAMOSC produktu. Dlatego `services/
 * magazyn-zapis.js` wola te sama funkcje jeszcze raz, na stanie odczytanym tuz przed PUT-em.
 */
export function czyWolnoNadpisac(naszSku, wSklepie) {
  const nasz = napis(naszSku);
  const ich = napis(wSklepie);
  // Bez naszego numeru nie ma czym nadpisac — to droga typowa dla kart przed przejeciem
  // numeru ze sklepu (`domena/przejecie-sku.js`).
  if (!nasz || !ich || tenSamNumer(nasz, ich)) return { wolno: true, powod: null };
  return {
    wolno: false,
    powod:
      `Produkt ma w sklepie numer „${ich}", a nasz rejestr mówi „${nasz}". Nie nadpisuję: ` +
      'numer w sklepie jest tożsamością produktu (adresy, eksporty, feed do Google), ' +
      'a takiego zapisu nie da się cofnąć z panelu. ' +
      'Najpierw uruchom import z kanału (uzupełni pusty numer karty) albo popraw numer w sklepie.',
  };
}
