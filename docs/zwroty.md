# Zwroty

Zakładka „Zwroty” zbiera w jednym miejscu zgłoszenia zwrotów pobrane z kanałów sprzedaży oraz zwroty zarejestrowane
w OMS. Zgłoszenie z kanału jest tylko informacją. Zwrot w OMS powstaje dopiero wtedy, gdy sprzedawca go rozliczy
kliknięciem. Dopiero zwrot w OMS wpływa na status zamówienia i raporty.

Przykłady dotyczą zmyślonej firmy „Pracownia Półcień”, która sprzedaje lampy i abażury.

## Zakładka i uprawnienie

Zakładka „Zwroty” jest w dziale Sprzedaż, w grupie Obsługa. Wymaga uprawnienia „Obsługa zwrotu i korekty”
(`zwroty-zamowienia`) — mają je domyślnie administrator, sprzedaż i produkcja. Licznik przy nazwie zakładki
to liczba pozycji w kolejce „Do decyzji”.

## Skąd biorą się zgłoszenia

OMS sam odpytuje kanały co 15 minut (także zaraz po starcie).

- **Allegro** — zgłoszenia zwrotów z konta, osobno dla każdego połączonego konta. Wystarcza zwykła zgoda na
  zamówienia; zgoda na zwroty pieniędzy nie jest do tego potrzebna.
- **ERLI** — zgłoszenia zapisane razem z zamówieniem; poller nie wychodzi do sieci.
- **WooCommerce** — zwroty pieniędzy wykonane już w sklepie, jako zgłoszenia ze statusem „Pieniądze oddane”.
- Kanały bez tej umiejętności są pomijane; zwrot rejestrujesz ręcznie z karty zamówienia.

Poller zapisuje tylko wybrane pola zgłoszenia. Rachunku bankowego kupującego nie zapisuje ani w bazie, ani w logu.
Błąd jednego kanału nie zatrzymuje pozostałych; ostatni błąd zostaje przy kursorze odczytu.

Status kanału jest sprowadzany do wspólnego statusu: Zgłoszony, W drodze, Doręczony, Pieniądze oddane, Odrzucony.
Status, którego OMS nie zna, dostaje nazwę „nieznany” i trafia do decyzji człowieka. Data doręczenia to dzień,
w którym OMS po raz pierwszy zobaczył status „doręczony” — potem się nie zmienia. Od niej liczą się terminy:
decyzja sprzedawcy do 7. dnia, a automatyczny zwrot pieniędzy przez kanał (Allegro) w 8. dniu.

## Kolejki

Kolejki to widoki tej samej listy, więc jeden wiersz może być w kilku naraz (poza „Bez zamówienia”). Przy każdej
jest licznik. Na stronie jest 50 wierszy. Kolejki od 1 do 6 obejmują tylko zgłoszenia i zwroty przypisane do zamówienia.

| Kolejka        | Co w niej jest                                                                                                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Do decyzji     | zgłoszenie doręczone bez zwrotu w OMS; zgłoszenie o nieznanym statusie; zwrot, którego ostatnie zlecenie zwrotu pieniędzy skończyło się statusem „Niezwrócony”, „Zwrócony częściowo”, „Odrzucony przez Allegro” albo „Wynik nieznany” |
| W drodze       | zgłoszenie zgłoszone albo w drodze                                                                                                                                                                                                    |
| Do rozliczenia | zgłoszenie z oddanymi już pieniędzmi, jeszcze bez zwrotu w OMS; zwrot bez oddanych pieniędzy, bez zlecenia w toku i spoza „Do decyzji”                                                                                                |
| Do korekty     | zwrot bez korekty, gdy zamówienie ma fakturę                                                                                                                                                                                          |
| Zamknięte      | zwrot z oddanymi pieniędzmi i korektą (albo bez faktury, więc bez korekty); zgłoszenie odrzucone                                                                                                                                      |
| Archiwalne     | zgłoszenie nierozliczone, które od ponad 60 dni nie zmieniło się w kanale; nie liczy się już do „Do decyzji” ani „W drodze”                                                                                                           |
| Bez zamówienia | zgłoszenie, którego nie udało się powiązać z zamówieniem w OMS (tylko tu)                                                                                                                                                             |
| Wszystkie      | wszystko                                                                                                                                                                                                                              |

Zwroty zapisane w OMS przed włączeniem pollera: zgłoszenie utworzone w kanale, zanim OMS pobrał pierwsze zgłoszenie
tego kanału, poller sam wiąże ze zwrotem OMS zapisanym przed pobraniem — tylko gdy przy zamówieniu jest dokładnie
jedno wolne zgłoszenie i jeden wolny zwrot. Taki zwrot nie wraca drugi raz w „Do rozliczenia”. Każdy inny układ
(dwa zgłoszenia, dwa zwroty, zwrot założony później) zostaje do decyzji człowieka.

Kolumny: zamówienie (numer, kanał, odnośnik do karty), data zgłoszenia, pozycje („nazwa × sztuki”), powód, status
(a przy zleceniu zwrotu pieniędzy także jego status), data doręczenia, termin decyzji („za N dni”, „dziś”,
„po terminie”), data automatycznego zwrotu, przewoźnik i numer nadania, prowizja zwrócona oraz akcja. Termin decyzji
pokazuje się tylko przy zgłoszeniu doręczonym, jeszcze nierozliczonym. „Do decyzji” jest posortowana od
najwcześniej doręczonych; pozostałe kolejki od najnowszych.

Akcja przy wierszu to „Rozlicz” (zgłoszenie bez zwrotu w OMS) albo „Zwrot” (przejście do ekranu zwrotu zamówienia).
Wiersz bez zamówienia nie ma akcji.

## Rozlicz

„Rozlicz” otwiera ekran zwrotu zamówienia (`/zamowienia/<id>/zwrot?zgloszenie=<id>`) z krokiem 1 wypełnionym
ze zgłoszenia:

- ilości pozycji, które zgłoszenie dopasowało do pozycji zamówienia (pozostałe 0);
- dostawa zaznaczona, gdy zgłoszenie obejmuje wszystkie pozostałe sztuki zamówienia;
- powód — polski opis powodu ze zgłoszenia;
- data — dzisiejsza.

Wszystko można zmienić. „Dalej — sprawdź sumę” prowadzi do kroku 2, gdzie widać kwoty i sumę (nic jeszcze nie jest
zapisane). Zapis robi „Zarejestruj zwrot”; w tej samej transakcji zgłoszenie zostaje powiązane z nowym zwrotem.
Drugie „Rozlicz” tego samego zgłoszenia kończy się odmową „Zgłoszenie jest już rozliczone”.

Rozliczenie zgłoszenia, w którym kanał już oddał pieniądze, nie oznacza pieniędzy jako oddanych — robisz to
przyciskiem „Pieniądze oddane” przy zwrocie, jak przy każdym zwrocie ręcznym. Miesiąc zwrotu w raportach to dzień
zwrotu pieniędzy: data z formularza przy „Zarejestruj zwrot”, a przy zwrocie zleconym z OMS dzień zlecenia.

Zwrot da się usunąć z ekranu zwrotu, dopóki pieniądze nie są oznaczone jako oddane i nie zlecono korekty. Korekta faktury i zgłoszenie
do KSeF to osobne kliknięcia; zwrot niczego z tego nie robi sam.

## Zwrot pieniędzy przez Allegro

Na kroku 2 formularza może pojawić się drugi przycisk, „Zapisz i zwróć pieniądze przez Allegro”. Zleca on Allegro
zwrot pieniędzy kupującemu z salda Allegro Finanse sprzedawcy. **Zlecenia nie da się anulować ani cofnąć.** Może
to zrobić każdy, kto ma uprawnienie „Obsługa zwrotu i korekty”.

### Warunki, by przycisk był widoczny

Wszystkie naraz (te same warunki OMS sprawdza ponownie przy zleceniu):

1. kanał ma umiejętność `zwrotPieniedzy` (dziś tylko Allegro);
2. konto ma zgodę „Zwroty pieniędzy” (zakresy `payments:*`, niżej);
3. płatność jest online i zamówienie niesie kwotę wpłaty;
4. płatność nie ma innego zlecenia w toku;
5. zgłoszenie (jeśli jest) nie ma statusu „Pieniądze oddane”;
6. zwrot nie zawiera dopłaty;
7. udało się odczytać z Allegro dotychczasowe zwroty pieniędzy zamówienia (limit 5 s).

Przy płatności za pobraniem przycisku nie ma. Zwrot rejestrujesz zwykłym „Zarejestruj zwrot”, a przy zgłoszeniu
z Allegro krok 2 pokazuje rachunek kupującego do przelewu („Rachunek do zwrotu”: właściciel i numer rachunku).
Rachunek jest pobierany z Allegro przy wyświetleniu ekranu i nigdy nie jest zapisywany — ani w bazie, ani w logu.
Gdy pobranie się nie uda, ekran pokazuje „Nie udało się pobrać rachunku z Allegro”.

### Co jest wysyłane

Przy wyborze przycisku wybierasz powód: „Odstąpienie od umowy” albo „Reklamacja”. OMS buduje zlecenie z pozycji
zwrotu: pozycja zwracana w całości idzie jako ilość, pozycja w niższej kwocie — jako kwota. Dostawa jest dodawana,
gdy zwrot ją obejmuje, i nie może przekroczyć zapłaconej dostawy. Zlecenie jest odrzucane przed wysłaniem, gdy
kwota pozycji przekracza zapłaconą albo łączna kwota przekracza pozostałą wpłatę (wpłata pomniejszona o wcześniejsze
zlecenia OMS i zwroty pieniędzy zlecone w Allegro).

### Potwierdzenie

Po wyborze przycisku pojawia się osobny ekran: kwota, konto Allegro, numer zamówienia i login kupującego. Przycisk
„Zwróć X zł” wysyła zlecenie. Każdy ekran potwierdzenia ma własny identyfikator zlecenia; dwuklik albo odświeżenie
strony nie utworzy drugiego zwrotu — to samo zlecenie wróci jako już istniejące.

### Statusy

| Status w OMS            | Znaczenie                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Wysyłanie               | zlecenie zapisane, trwa wysyłka do Allegro                                                                           |
| Wynik nieznany          | nie ma odpowiedzi Allegro (zerwane połączenie, limit 30 s, błąd serwera) albo proces zatrzymał się w trakcie wysyłki |
| Zlecony                 | Allegro przyjęło zlecenie, jeszcze go nie wykonało                                                                   |
| W realizacji            | Allegro wykonuje zwrot                                                                                               |
| Zwrócony                | pieniądze dotarły do kupującego                                                                                      |
| Zwrócony częściowo      | Allegro zwróciło tylko część kwoty                                                                                   |
| Niezwrócony             | Allegro anulowało zlecenie (np. brak środków na saldzie przez 24 godziny)                                            |
| Odrzucony przez Allegro | Allegro odrzuciło zlecenie przy wysyłce albo po sprawdzeniu                                                          |

Zlecenie zapisane w OMS bez odpowiedzi trafia po 2 minutach do „Wynik nieznany”. Status w toku odświeża poller co
15 minut. Po statusie „Zwrócony” OMS oznacza pieniądze jako oddane z dniem zlecenia. Przy „Zwrócony częściowo”,
„Niezwrócony” i „Odrzucony przez Allegro” pieniądze nie są oznaczone, a zwrot trafia do kolejki „Do decyzji”.
Ręczny przycisk „Pieniądze oddane” jest ukryty, dopóki zlecenie jest w toku.

### „Sprawdź” i „Zleć ponownie”

- **„Sprawdź”** (przy statusie „Wynik nieznany”) wysyła to samo zlecenie jeszcze raz, z tym samym identyfikatorem.
  Allegro rozpoznaje powtórzenie i oddaje wynik pierwszego zlecenia — nie tworzy drugiego zwrotu. Poller nigdy
  sam nie ponawia wysyłki.
- **„Zleć ponownie”** jest po statusach „Niezwrócony” i „Odrzucony przez Allegro”. Otwiera ekran potwierdzenia z tym
  samym ładunkiem (bez edycji) i nowym identyfikatorem; warunki i sufit kwoty są sprawdzane od nowa. Data zwrotu
  przesuwa się na dziś. Gdy zwrot ma już korektę, przycisku nie ma. Po „Zwrócony częściowo” nie ma „Zleć ponownie” —
  resztę rozstrzygasz w Allegro.

Każde zlecenie zostawia wpis w dzienniku zamówienia.

## Zakresy `payments:*`

Zwroty pieniędzy wymagają dwóch dodatkowych uprawnień aplikacji Allegro: `payments:read` (odczyt wyników zwrotów)
i `payments:write` (zlecanie). Zgoda jest opcjonalna — konto bez niej działa jak dotąd, a przycisku zwrotu
pieniędzy po prostu nie ma. Stan zgody to wiersz „Zwroty pieniędzy” na stronie konta. Jak ją włączyć:
`docs/allegro-podlaczenie.md`, rozdział „Zwroty pieniędzy”.

## Prowizja zwrócona

Przy każdym przebiegu poller czyta z Allegro zwroty prowizji (rabaty transakcyjne) i łączy je z pozycjami zamówień.
Kolumna „Prowizja zwrócona” pokazuje sumę przyznanych zwrotów prowizji dla zamówienia. To tylko informacja —
OMS nie składa wniosków o zwrot prowizji.

## Przyjęcie towaru na stan

Gdy w OMS są włączone stany magazynowe, ekran zwrotu pokazuje przy zarejestrowanym zwrocie
tabelę „Przyjmij towar”: pozycja, ilość zwrócona, ilość już przyjęta, ilość przyjmowana teraz (nie więcej niż
zostało) i ocena — „Do sprzedaży” albo „Uszkodzone”. Na stan wraca tylko towar „Do sprzedaży”: OMS dopisuje przyjęcie
w ruchach magazynowych; „Uszkodzone” jest tylko odnotowane. Pozycja musi mieć kartę produktu, inaczej odmowa
„Pozycja bez karty produktu”. Ponowne wysłanie tego samego formularza nie przyjmie towaru drugi raz. Status
„Doręczony” przy zgłoszeniu nie jest przyjęciem — towar przyjmujesz sam.
