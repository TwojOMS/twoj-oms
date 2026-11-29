export function pozycjaZamowienia(p) {
  return {
    id: p.id ?? null,
    numer: p.numer ?? null,
    kanal: p.kanal ?? null,
    status: p.status ?? null,
    oplacone: p.oplacone ?? null,
    utworzone_at: p.utworzone_at ?? null,
    suma_gr: p.suma_gr ?? null,
    waluta: p.waluta ?? null,
  };
}

export function szczegolyZamowienia(z, stanWysylki) {
  const { dostawa, platnosc } = z;
  return {
    id: z.id ?? null,
    numer: z.numer ?? null,
    kanal: z.kanal ?? null,
    status: z.status ?? null,
    utworzone_at: z.utworzone_at ?? null,
    suma_gr: z.suma_gr ?? null,
    waluta: z.waluta ?? null,
    pozycje:
      z.pozycje?.map((p) => ({
        nazwa: p.nazwa ?? null,
        sku: p.sku ?? null,
        ilosc: p.ilosc ?? null,
        cena_brutto_gr: p.cena_brutto_gr ?? null,
        stawka_vat: p.stawka_vat ?? null,
      })) ?? null,
    dostawa: dostawa == null ? null : { metoda: dostawa.metoda ?? null },
    platnosc: platnosc == null ? null : { metoda: platnosc.metoda ?? null, oplacone: platnosc.oplacone ?? null },
    faktura_chce: Boolean(z.faktura?.chce),
    wysylka:
      stanWysylki == null
        ? { wyslane: false, wyslane_at: null, anulowane: false }
        : {
            wyslane: stanWysylki.wyslane ?? null,
            wyslane_at: stanWysylki.wyslaneAt ?? null,
            anulowane: stanWysylki.anulowane ?? null,
          },
  };
}

export function pozycjaProduktu(p) {
  return {
    id: p.id ?? null,
    sku: p.sku ?? null,
    nazwa: p.nazwa ?? null,
    ean: p.ean ?? null,
    cena_gr: p.cena_gr ?? null,
    stawka_vat: p.stawka_vat ?? null,
    kategoria: p.kategoria ?? null,
    wycofana: p.wycofana ?? null,
  };
}

export function szczegolyProduktu(p) {
  const { wymiary } = p;
  return {
    id: p.id ?? null,
    sku: p.sku ?? null,
    nazwa: p.nazwa ?? null,
    opis: p.opis ?? null,
    ean: p.ean ?? null,
    cena_gr: p.cena_gr ?? null,
    stawka_vat: p.stawka_vat ?? null,
    kategoria: p.kategoria ?? null,
    wymiary:
      wymiary == null
        ? null
        : {
            szerokosc_mm: wymiary.szerokosc_mm ?? null,
            wysokosc_mm: wymiary.wysokosc_mm ?? null,
            glebokosc_mm: wymiary.glebokosc_mm ?? null,
          },
    waga_g: p.waga_g ?? null,
    wycofana: p.wycofana ?? null,
    utworzony_at: p.utworzony_at ?? null,
    zmieniony_at: p.zmieniony_at ?? null,
    w_sklepach:
      p.w_sklepach?.map((oferta) => ({
        kanal: oferta.kanal ?? null,
        id_w_sklepie: oferta.id_w_sklepie ?? null,
        nazwa: oferta.nazwa ?? null,
        cena_gr: oferta.cena_gr ?? null,
        dostepna_w_sklepie: oferta.dostepna_w_sklepie ?? null,
        zdjecia: oferta.zdjecia ?? null,
      })) ?? null,
  };
}

export function pozycjaStanu(p) {
  return {
    karta_id: p.karta_id ?? null,
    sku: p.sku ?? null,
    stan: p.stan ?? null,
    od: p.od ?? null,
  };
}

export function pozycjaSprzedazy(p) {
  return {
    numer: p.numer ?? null,
    kanal: p.kanal ?? null,
    kwotaBrutto: p.kwotaBrutto ?? null,
    waluta: p.waluta ?? null,
    dataZlozenia: p.dataZlozenia ?? null,
    dzien: p.dzien ?? null,
  };
}

export function pozycjaStatusu(s) {
  return {
    klucz: s.klucz ?? null,
    nazwa: s.nazwa ?? null,
    wlasny: s.wlasny ?? null,
  };
}
