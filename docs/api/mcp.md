# Agent AI (MCP) w Twoim OMS-ie

Podłącz agenta AI przez MCP, aby pytać zwykłym językiem o zamówienia, produkty, stany magazynowe i sprzedaż. Możesz zapytać na przykład „Które zamówienia czekają na zapłatę?” albo „Których produktów zostało mniej niż pięć sztuk?”.

Serwer MCP działa **tylko do odczytu** i udostępnia dane jednej firmy. Agent nie zmieni zamówienia ani stanu magazynowego, nie nada przesyłki i nie wystawi faktury. Z modelem AI łączy się Twój program. Dane pobrane przez agenta mogą trafić do dostawcy AI, z którego korzysta ten program.

**Dane osobowe klientów są pomijane.** W wynikach zamówień nie ma imion i nazwisk, e-maili, telefonów, adresów dostawy, identyfikatorów ani opisów punktów odbioru, NIP-ów i pozostałych danych nabywcy z faktury, uwag klienta ani surowych danych zamówienia. Szczegóły zawierają metodę dostawy i stan wysyłki, bez numeru przesyłki. Z danych faktury zostaje tylko informacja, czy klient jej chce.

## Adres i klucz

Adres serwera to `https://<twój-oms>/api/v1/mcp`. Własny adres znajdziesz w **Ustawienia → Zespół i dostęp → Agenci AI**.

**Załóż osobny klucz dla agenta** w **Ustawienia → Zespół i dostęp → Klucze API**. Wybierz `mcp:odczyt` i tylko te zakresy danych, których agent potrzebuje. Program przesyła klucz w nagłówku `Authorization: Bearer …`. Zachowaj go po utworzeniu, bo OMS pokazuje go tylko raz.

`mcp:odczyt` pozwala wysyłać żądania MCP. `tools/list` pokazuje narzędzia dostępne dla zakresów danych klucza. Aby wywołać narzędzie, klucz musi mieć również zakres z tabeli.

## Narzędzia

| Narzędzie          | Co zwraca                                                                                                                                                                                                                                                              | Argumenty                                                                                                                                                                 | Wymagany zakres danych |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `zamowienia_lista` | Zamówienia z ID, numerem, kanałem, statusem, datą utworzenia, kwotą, walutą i informacją o opłaceniu.                                                                                                                                                                  | Opcjonalne `status` (klucz z narzędzia `statusy`), `kanal`, `numer`, `oplacone` (`tak` lub `nie`), `od`, `do`, `ile`, `po`.                                               | `zamowienia:odczyt`    |
| `zamowienie`       | Szczegóły jednego zamówienia, w tym pozycje, metoda dostawy, metoda i stan płatności, informacja o życzeniu faktury i stan wysyłki. Gdy brak zamówienia, zwraca `{"zamowienie":null}`.                                                                                 | Podaj dodatnie całkowite `id` albo parę `numer` i `kanal`.                                                                                                                | `zamowienia:odczyt`    |
| `statusy`          | Statusy zamówień z kluczem, nazwą i oznaczeniem, czy status jest własny.                                                                                                                                                                                               | Bez argumentów.                                                                                                                                                           | `zamowienia:odczyt`    |
| `produkty`         | Listę kart produktów z ID, SKU, nazwą, EAN, ceną, VAT-em, kategorią i oznaczeniem wycofania.                                                                                                                                                                           | Opcjonalne `szukaj` (2–100 znaków z nazwy, SKU lub EAN), `sku`, `kategoria`, `wycofane` (`tak`, `nie` lub `wszystkie`), `zmienione_od` (ISO 8601 ze strefą), `ile`, `po`. | `produkty:odczyt`      |
| `produkt`          | Kartę produktu z opisem, wymiarami, wagą, ceną i ofertami w sklepach. Gdy brak karty, zwraca `{"produkt":null}`.                                                                                                                                                       | Wymagane dodatnie całkowite `id`.                                                                                                                                         | `produkty:odczyt`      |
| `stany`            | Stany magazynowe z ID karty, SKU, liczbą sztuk i datą, od której OMS liczy stany magazynowe (`od`).                                                                                                                                                                    | Opcjonalne `sku` (jedno), `ponizej` (całkowity próg, stan ma być od niego mniejszy), `ile`, `po`.                                                                         | `stany:odczyt`         |
| `sprzedaz`         | Listę `zamowienia` z polami `numer`, `kanal`, `kwotaBrutto` (tekst), `waluta`, `dataZlozenia` i `dzien` oraz `liczba` wszystkich zamówień w okresie. Tablica `sumy` zawiera po jednej pozycji `{waluta, suma_gr, liczba}` dla każdej waluty, w kolejności kodów walut. | Wymagane `od` i `do`, maksymalnie 92 dni łącznie.                                                                                                                         | `sprzedaz:odczyt`      |

Filtry `od` i `do` w zamówieniach i sprzedaży obejmują oba dni graniczne w strefie `Europe/Warsaw`. Daty podaj w formacie `RRRR-MM-DD`. Pola kwotowe zakończone na `_gr` są w setnych częściach wskazanej waluty. W każdej pozycji `sumy` pole `suma_gr` oznacza sumę brutto, a `liczba` liczbę zamówień w danej walucie. Pole `dzien` w sprzedaży pozwala grupować zamówienia według polskiej daty złożenia.

Udany wynik narzędzia zawiera dane w `structuredContent` i ten sam JSON jako tekst w `content`.

## Wielkość wyników i limit wywołań

W narzędziach `zamowienia_lista`, `produkty` i `stany` parametr `ile` określa wielkość strony od 1 do 50 pozycji (domyślnie 20). Aby pobrać kolejną stronę, ustaw `po` na wartość `nastepny` z poprzedniego wyniku. `nastepny: null` oznacza koniec listy.

Wynik zapisany jako JSON może mieć do **40 000 znaków**. Przy większym wyniku serwer ponawia odczyt ze stroną o połowę mniejszą, aż wynik się zmieści lub na stronie zostanie jedna pozycja. Kursor `nastepny` odpowiada stronie, którą serwer faktycznie zwrócił. Jeśli wynik nadal przekracza limit, serwer zwraca „Wynik za duży — zawęź zapytanie, podając krótszy okres.” (narzędzia z `od` i `do`) albo „Wynik przekracza limit odpowiedzi. Sprawdź dane w panelu OMS.” (pozostałe narzędzia).

Limit to **120 wywołań na minutę na klucz**, wspólnie dla MCP i reszty API. `tools/call` z odczytem danych zużywa co najmniej dwa wywołania, jedno na samo żądanie i kolejne na odczyt. Daje to do **60 wywołań narzędzi na minutę**. Pobranie szczegółów zamówienia zużywa 3 wywołania przy wyszukaniu po `id` i 4 przy wyszukaniu po `numer` i `kanal`. Każda próba z mniejszą stroną również zużywa jedno wywołanie.

Po przekroczeniu limitu program dostaje HTTP `429` (w Codex CLI komunikat zawiera „Transport send error … HTTP 429”). Pytania o szczegóły wielu zamówień szybko wyczerpują limit, więc zawęź okres lub, gdy dane zbiorcze wystarczą, użyj `sprzedaz` lub `zamowienia_lista`.

## Transport i wersje protokołu

Serwer przyjmuje `POST` z `Content-Type: application/json` i jedną wiadomością JSON-RPC 2.0. Jeśli wysyłasz nagłówek `Accept`, musi on dopuszczać `application/json`. Na żądanie z `id` dostaniesz jedną odpowiedź JSON. Prawidłowe powiadomienie bez `id` dostaje HTTP `202` z pustą treścią. Serwer dodaje `Cache-Control: no-store`. Połączenie działa bez strumienia SSE i bez sesji MCP (`Mcp-Session-Id`).

Obsługiwane wersje MCP to `2025-11-25`, `2025-06-18` i `2025-03-26`. `initialize` zwraca żądaną wersję, jeśli jest obsługiwana, a w pozostałych przypadkach `2025-11-25`. W dalszych żądaniach z `id` możesz przesyłać uzgodnioną wersję w `MCP-Protocol-Version`. Serwer obsługuje metody `initialize`, `ping`, `tools/list` i `tools/call`.

## Dziennik agenta

Dziennik obejmuje wywołania narzędzi dostępnych w ramach zakresów klucza. Zapisuje datę i godzinę wywołania, identyfikator klucza, nazwę narzędzia, wynik, czas wykonania i liczbę zwróconych pozycji, jeśli jest dostępna. Z argumentów zapisuje wyłącznie nazwy o długości 1–40 znaków, złożone z małych liter `a–z` lub podkreśleń. Dziennik MCP nie zapisuje wartości argumentów ani treści odpowiedzi.

Wpisy są przechowywane przez 90 dni. W **Ustawienia → Zespół i dostęp → Agenci AI** administrator może zobaczyć 50 ostatnich wywołań z nazwą klucza.

## Konfiguracja programów

W przykładach zastąp `<twój-oms>` adresem własnego OMS-u. Ustaw `TWOJ_OMS_KLUCZ` w środowisku, z którego uruchamiasz program, jeśli konfiguracja korzysta z tej zmiennej. Trzymaj swój klucz poza plikami trafiającymi do repozytorium.

### Claude Code

Dodaj serwer w swoim profilu (sprawdzone w działaniu 29.11.2026, Claude Code 2.1.309).

<!-- SPRAWDZONO: 29.11.2026, Claude Code 2.1.309 -->

```bash
claude mcp add --transport http --scope user twoj-oms 'https://<twój-oms>/api/v1/mcp' \
  --header "Authorization: Bearer $TWOJ_OMS_KLUCZ"
```

Przy nieprawidłowym kluczu `claude mcp list` pokazuje komunikat `✘ Failed to connect — Server rejected the configured Authorization header (HTTP 401).` Załóż wtedy nowy klucz w **Ustawienia → Zespół i dostęp → Agenci AI**.

### Codex CLI

Dodaj wpis w swoim `config.toml` (sprawdzone w działaniu 29.11.2026, Codex CLI 0.169.0).

<!-- SPRAWDZONO: 29.11.2026, Codex CLI 0.169.0 -->

```toml
[mcp_servers.twoj-oms]
url = "https://<twój-oms>/api/v1/mcp"
bearer_token_env_var = "TWOJ_OMS_KLUCZ"
```

### Cursor

Dodaj wpis w `mcp.json` (według dokumentacji programu).

<!-- SPRAWDZONO: według dokumentacji programu -->

```json
{
  "mcpServers": {
    "twoj-oms": {
      "url": "https://<twój-oms>/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${env:TWOJ_OMS_KLUCZ}" }
    }
  }
}
```

### VS Code

Dodaj wpis w `.vscode/mcp.json` (według dokumentacji programu). VS Code poprosi o klucz w polu z ukrytą wartością.

<!-- SPRAWDZONO: według dokumentacji programu -->

```json
{
  "inputs": [
    { "type": "promptString", "id": "TWOJ_OMS_KLUCZ", "description": "Klucz API Twojego OMS-u", "password": true }
  ],
  "servers": {
    "twoj-oms": {
      "type": "http",
      "url": "https://<twój-oms>/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${input:TWOJ_OMS_KLUCZ}" }
    }
  }
}
```

### Gemini CLI

Dodaj wpis w `settings.json` (według dokumentacji programu).

<!-- SPRAWDZONO: według dokumentacji programu -->

```json
{
  "mcpServers": {
    "twoj-oms": {
      "httpUrl": "https://<twój-oms>/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${TWOJ_OMS_KLUCZ}" }
    }
  }
}
```

### Claude Desktop i pomost stdio

Claude Desktop może łączyć się przez lokalny pomost stdio (według dokumentacji programu). W panelu swojego OMS-u otwórz **Ustawienia → Zespół i dostęp → Agenci AI** i kliknij **Pobierz pomost**. Jeśli otwierasz adres pobrania bezpośrednio, użyj ścieżki `/ustawienia/agenci-ai/pomost.mjs` na swoim OMS-ie po zalogowaniu jako administrator. Pomost wymaga Node.js 20 lub nowszego i działa bez dodatkowych pakietów. Przekazuje wiadomości między standardowym wejściem i wyjściem programu a adresem MCP przez HTTPS.

<!-- SPRAWDZONO: według dokumentacji programu -->

W `claude_desktop_config.json` podaj pełną ścieżkę do pobranego pliku. Ustaw `TWOJ_OMS_ADRES` na adres OMS-u bez `/api/v1/mcp`, a w `TWOJ_OMS_KLUCZ` wpisz swój klucz w miejsce przykładowej wartości. Klucz i adres przekazuje się pomostowi przez zmienne środowiskowe.

```json
{
  "mcpServers": {
    "twoj-oms": {
      "command": "node",
      "args": ["/pełna/ścieżka/do/pomost.mjs"],
      "env": {
        "TWOJ_OMS_ADRES": "https://<twój-oms>",
        "TWOJ_OMS_KLUCZ": "WSTAW_TUTAJ_KLUCZ_AGENTA"
      }
    }
  }
}
```

## Błędy

Błędy HTTP mają pola `kod` i `powod`. Błędy JSON-RPC wracają z HTTP `200` i obiektem `error` zawierającym `code` i `message`.

| Kod               | Kiedy występuje                                                                                                                                                     | Co zrobić                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP `400`        | `zadanie` przy tablicy wiadomości albo niepoprawnym JSON-ie, `wersja` przy nieobsługiwanej wersji w `MCP-Protocol-Version` w żądaniu z `id` innym niż `initialize`. | Wyślij jedną poprawną wiadomość i użyj wersji zwróconej przez `initialize`.                                                                                       |
| HTTP `401`        | Brak klucza albo klucz jest niepoprawny, odwołany lub wygasł.                                                                                                       | Sprawdź nagłówek `Authorization: Bearer …` i w razie potrzeby załóż nowy klucz.                                                                                   |
| HTTP `403`        | `brak_zakresu` przy braku `mcp:odczyt` lub `origin`, gdy `Origin` jest pusty, nieprawidłowy albo ma inny host niż nagłówek `Host`.                                  | Użyj klucza z `mcp:odczyt` lub popraw `Origin`, zależnie od pola `kod`.                                                                                           |
| HTTP `405`        | `metoda` przy `GET` z ważnym kluczem, z nagłówkiem odpowiedzi `Allow: POST`.                                                                                        | Skonfiguruj program do wysyłania żądań `POST`.                                                                                                                    |
| HTTP `406`        | `typ`, gdy `Accept` nie dopuszcza `application/json`.                                                                                                               | Dodaj `application/json` do `Accept`.                                                                                                                             |
| HTTP `413`        | `plik`, gdy treść żądania przekracza 65 536 bajtów.                                                                                                                 | Zmniejsz treść żądania.                                                                                                                                           |
| HTTP `415`        | `typ` przy nieobsługiwanym `Content-Type`.                                                                                                                          | Ustaw `Content-Type: application/json`.                                                                                                                           |
| HTTP `429`        | `limit` po wyczerpaniu limitu klucza lub po zbyt wielu nieudanych próbach klucza z jednego IP.                                                                      | Odczekaj tyle sekund, ile wskazuje `Retry-After`, i sprawdź klucz, jeśli powodem były nieudane próby.                                                             |
| JSON-RPC `-32600` | Niepoprawna wiadomość JSON-RPC, na przykład bez `jsonrpc: "2.0"`, bez tekstowego `method` lub z niepoprawnym `id`.                                                  | Popraw strukturę wiadomości, podając dla żądania `id` jako tekst lub liczbę.                                                                                      |
| JSON-RPC `-32601` | Nieznana metoda JSON-RPC.                                                                                                                                           | Użyj jednej z obsługiwanych metod.                                                                                                                                |
| JSON-RPC `-32602` | Błędne parametry `tools/call` albo narzędzie nie istnieje lub jest spoza zakresów klucza.                                                                           | Przy błędnej wartości komunikat podaje dozwolony zakres lub wartości, jeśli określa je schemat. Sprawdź też nazwę i argumenty w `tools/list` oraz zakresy klucza. |
| JSON-RPC `-32603` | Nieoczekiwany błąd podczas obsługi wywołania narzędzia.                                                                                                             | Ponów próbę i zgłoś błąd administratorowi OMS-u, jeśli się powtarza.                                                                                              |

Narzędzie może też zwrócić `result.isError: true` i opis w `content`, na przykład gdy wynik jest za duży albo wewnętrzny odczyt API został odrzucony. Jeśli limit wyczerpie się już w trakcie odczytu danych przez narzędzie, komunikat pojawi się w `content`. Odczekaj i ponów próbę.
