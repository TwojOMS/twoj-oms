import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import { describe, expect, it } from 'vitest';

// Fragment „podgląd oferty jak na Allegro” renderowany z modelu `podglad`, jaki daje trasa podglądu opisu.
// Bez bazy i trasy — sam szablon.
const widok = fileURLToPath(new URL('../../../src/moduly/magazyn/widoki/_podglad-opisu-allegro.ejs', import.meta.url));

const renderuj = (podglad) => ejs.renderFile(widok, { podglad });

function model(zmiany = {}) {
  return {
    rodzaj: 'karta',
    kartaId: 7,
    konta: [
      { klucz: 'glowne', nazwa: 'Pracownia Półcień' },
      { klucz: 'drugie', nazwa: 'Abażury z pracowni' },
    ],
    konto: 'drugie',
    adresKont: '/ustawienia/integracje',
    wybierzProdukt: false,
    blad: null,
    bledy: [],
    ostrzezenia: [],
    szkic: null,
    ...zmiany,
  };
}

const zdjecia = (n) => Array.from({ length: n }, (_, i) => `/magazyn/zdjecia/abazur-${i + 1}.webp`);

function szkic(zmiany = {}) {
  return {
    nazwa: 'Abażur lniany kremowy 40 cm',
    zdjecia: zdjecia(3),
    cena: '129,00 zł',
    parametry: [
      { nazwa: 'Kolor abażuru', wartosc: 'kremowy' },
      { nazwa: 'Średnica', wartosc: '40 cm' },
      { id: '24680', nazwa: null, wartosc: 'len' },
      { nazwa: null, wartosc: 'ręcznie szyty' },
    ],
    sekcje: [
      { elementy: [{ typ: 'tekst', html: '<h1>Lniany abażur</h1><p>Szyty <b>ręcznie</b>.</p>' }] },
      {
        elementy: [
          { typ: 'zdjecie', url: '/magazyn/zdjecia/abazur-2.webp' },
          { typ: 'tekst', html: '<ul><li>len</li><li>bawełna</li></ul>' },
        ],
      },
      { elementy: [{ typ: 'zdjecie', url: '' }] },
    ],
    ...zmiany,
  };
}

const ile = (html, wzor) => (html.match(wzor) ?? []).length;

describe('fragment podglądu oferty jak na Allegro', () => {
  it('korzeń ma klasę i znacznik, którymi okno go znajduje', async () => {
    const html = await renderuj(model());
    expect(html).toMatch(/<div class="opa" data-podglad-opisu>/);
  });

  it('wybór konta z zaznaczonym bieżącym kontem, gdy są konta', async () => {
    const html = await renderuj(model());
    // Fragment trafia do okna w formularzu edytora — pole bez `name`, żeby nie poszło z zapisem; okno czyta je po znaczniku.
    expect(html).toMatch(/<label class="opa-konto">Konto Allegro\s*<select data-opa-konto>/);
    expect(html).not.toMatch(/<select[^>]*\sname=/);
    expect(html).toMatch(/<option value="drugie" selected>Abażury z pracowni<\/option>/);
    expect(html).toMatch(/<option value="glowne">Pracownia Półcień<\/option>/);
    expect(html).not.toContain('Podłącz konto Allegro');
  });

  it('bez kont: „Podłącz konto Allegro…” z odnośnikiem do ustawień, bez wyboru konta', async () => {
    const html = await renderuj(model({ konta: [], konto: null }));
    expect(html).toContain('Podłącz konto Allegro, żeby zobaczyć podgląd');
    expect(html).toMatch(/<a href="\/ustawienia\/integracje">/);
    expect(html).not.toContain('data-opa-konto');
  });

  it('szablon bez produktu: „Wybierz produkt…”', async () => {
    const html = await renderuj(model({ rodzaj: 'szablon', kartaId: null, wybierzProdukt: true }));
    expect(html).toContain('Wybierz produkt, żeby zobaczyć podgląd');
    expect(html).not.toContain('opa-oferta');
  });

  it('błąd zapytania pokazuje komunikat', async () => {
    const html = await renderuj(model({ blad: 'Sekcje opisu są niepoprawne' }));
    expect(html).toMatch(/role="alert"[^>]*>Sekcje opisu są niepoprawne</);
  });

  it('pełny szkic: galeria z dużym pierwszym zdjęciem i paskiem miniatur, nazwa, cena, parametry', async () => {
    const html = await renderuj(model({ szkic: szkic() }));
    expect(ile(html, /class="opa-galeria-duze"/g)).toBe(1);
    expect(html).toMatch(/class="opa-galeria-duze"[^>]*src="\/magazyn\/zdjecia\/abazur-1\.webp"/);
    expect(ile(html, /class="opa-miniatura"/g)).toBe(3);
    expect(html).toMatch(/<h2 class="opa-nazwa">Abażur lniany kremowy 40 cm<\/h2>/);
    expect(html).toMatch(/class="opa-cena">129,00 zł</);
    expect(html).toContain('Parametry');
    expect(html).toMatch(/<th scope="row">Kolor abażuru<\/th>\s*<td>kremowy<\/td>/);
    expect(html).toMatch(/<th scope="row">Średnica<\/th>\s*<td>40 cm<\/td>/);
    expect(html).toMatch(/<th scope="row">24680<\/th>\s*<td>len<\/td>/);
    expect(html).toMatch(/<th scope="row">—<\/th>\s*<td>ręcznie szyty<\/td>/);
  });

  it('17 zdjęć daje najwyżej 16 miniatur', async () => {
    const html = await renderuj(model({ szkic: szkic({ zdjecia: zdjecia(17) }) }));
    expect(ile(html, /class="opa-miniatura"/g)).toBe(16);
    expect(html).not.toContain('abazur-17.webp');
  });

  it('opis: sekcja jednoelementowa na całą szerokość, dwuelementowa obok siebie', async () => {
    const html = await renderuj(model({ szkic: szkic() }));
    expect(html).toMatch(/<h2[^>]*>Opis<\/h2>/);
    expect(ile(html, /class="opa-sekcja opa-sekcja--1"/g)).toBe(2);
    expect(ile(html, /class="opa-sekcja opa-sekcja--2"/g)).toBe(1);
    // Tekst z dozwolonymi znacznikami idzie surowo — trasa już go oczyściła.
    expect(html).toContain('<h1>Lniany abażur</h1><p>Szyty <b>ręcznie</b>.</p>');
    expect(html).toContain('<ul><li>len</li><li>bawełna</li></ul>');
    expect(html).toMatch(/<img[^>]*src="\/magazyn\/zdjecia\/abazur-2\.webp"/);
  });

  it('puste miejsce na zdjęcie (url "") daje szarą ramkę z tekstem dla czytnika, nie znika', async () => {
    const html = await renderuj(model({ szkic: szkic() }));
    expect(ile(html, /class="opa-brak-zdjecia"/g)).toBe(1);
    expect(html).toMatch(/class="opa-brak-zdjecia"[\s\S]*?Brak zdjęcia w tym miejscu/);
    expect(html).not.toMatch(/<img[^>]*src=""/);
  });

  it('blokady: nagłówek, lista z odnośnikami, pod nią przygaszone ostrzeżenia', async () => {
    const html = await renderuj(
      model({
        bledy: [
          {
            tekst: 'Sekcja 3: produkt nie ma 4. zdjęcia',
            odnosniki: [{ adres: '/magazyn/7#galeria', napis: 'Dodaj zdjęcie' }],
          },
          { tekst: 'Brak kategorii Allegro', odnosniki: [{ adres: null, napis: 'Uzupełnij na karcie' }] },
        ],
        ostrzezenia: ['Nazwa ma ponad 70 znaków'],
        szkic: szkic(),
      }),
    );
    expect(html).toContain('Tej oferty nie da się jeszcze wystawić:');
    expect(html).toMatch(
      /<li>Sekcja 3: produkt nie ma 4\. zdjęcia\s*<a href="\/magazyn\/7#galeria">Dodaj zdjęcie<\/a>/,
    );
    expect(html).toMatch(/<li>Brak kategorii Allegro\s*Uzupełnij na karcie<\/li>/);
    expect(html).toMatch(/class="opa-ostrzezenia"[\s\S]*Nazwa ma ponad 70 znaków/);
    expect(html.indexOf('opa-blokady')).toBeLessThan(html.indexOf('opa-ostrzezenia'));
    expect(html.indexOf('opa-ostrzezenia')).toBeLessThan(html.indexOf('opa-oferta'));
  });

  it('bez blokad nie ma nagłówka blokad', async () => {
    const html = await renderuj(model({ szkic: szkic() }));
    expect(html).not.toContain('Tej oferty nie da się jeszcze wystawić');
  });

  it('nazwa, parametry, konta i blokady są escapowane', async () => {
    const html = await renderuj(
      model({
        konta: [{ klucz: 'k"1', nazwa: '<i>konto</i>' }],
        konto: 'k"1',
        bledy: [{ tekst: '<b>zły</b>', odnosniki: [{ adres: '/a?x="1"', napis: '<u>n</u>' }] }],
        ostrzezenia: ['<em>uwaga</em>'],
        szkic: szkic({
          nazwa: '<script>alert(1)</script> Abażur',
          cena: '<s>1</s>',
          parametry: [{ nazwa: '<img src=x>', wartosc: '<script>w</script>' }],
        }),
      }),
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Abażur');
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).toContain('&lt;script&gt;w&lt;/script&gt;');
    expect(html).toContain('&lt;i&gt;konto&lt;/i&gt;');
    expect(html).toContain('value="k&#34;1"');
    expect(html).toContain('&lt;b&gt;zły&lt;/b&gt;');
    expect(html).toContain('&lt;u&gt;n&lt;/u&gt;');
    expect(html).toContain('&lt;em&gt;uwaga&lt;/em&gt;');
    expect(html).toContain('&lt;s&gt;1&lt;/s&gt;');
  });

  it('szkic bez zdjęć i bez ceny nie wywraca widoku', async () => {
    const html = await renderuj(model({ szkic: szkic({ zdjecia: [], cena: null, sekcje: [], parametry: [] }) }));
    expect(ile(html, /class="opa-miniatura"/g)).toBe(0);
    expect(html).toContain('Brak zdjęć');
    expect(html).toContain('Brak ceny');
  });
});
