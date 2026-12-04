# Zapisane odpowiedzi API Allegro — wiadomości i sprawy

Kształt odpowiedzi `/messaging` i `/sale/issues` zapisany z prawdziwego API. **Wszystkie wartości są zmyślone**
(Pracownia Półcień); prawdziwe są nazwy pól, typy, wartości wyliczeniowe i formaty dat.

## 1. Wiadomości i załączniki — `messaging-wiadomosci.json`, `messaging-watek.json`

- `attachments[]` w wiadomości: `{ fileName, mimeType, url, status }`. **Nie ma pola `id`** — identyfikator to
  ostatni segment `url` (`https://upload.allegro.pl/message-center/message-attachments/<id>`). Widziany tylko
  `status: "SAFE"`; pobieramy wyłącznie `SAFE`, każdy inny status = „Nie udało się pobrać — otwórz w Allegro”.
- `hasAdditionalAttachments: boolean` — przy `true` pokaż „Więcej załączników w Allegro”.
- **Pobranie działa:** `GET https://api.allegro.pl/messaging/message-attachments/<id>`, `Accept: */*` → 200,
  `Content-Type` = `mimeType` z wiadomości, jest `Content-Disposition`, **brak `Content-Length`** (limit rozmiaru
  licz na strumieniu, nie z nagłówka). Zmierzone pliki: JPEG 840 696 B (`ffd8ffe0…`), PDF 51 570 B (`%PDF-1.4`).
- `type` wiadomości: widziane `MESSAGE_CENTER` i `ASK_QUESTION` (pytanie z przycisku przy ofercie/zamówieniu).
  `relatesTo.order.id` / `relatesTo.offer.id` wskazują zamówienie lub ofertę wprost — używaj przed dopasowaniem
  po loginie (`zamowienieWatku`).
- Wątek (`GET /messaging/threads/{id}` i lista): `{ id, read, lastMessageDateTime, interlocutor{login, avatarUrl} }`
  — **bez pola `type`**. Poller wpisuje dziś `typ = 'COMMON'` z braku pola (`poller-wiadomosci.js:69`), więc rodzaj
  rozmowy bierz z `type` wiadomości, nie wątku.

## 2. Dyskusje i reklamacje — `issues-lista.json`, `issues-czat.json`

- Dalej w `GET /sale/issues` (`Accept: application/vnd.allegro.beta.v1+json`); `/sale/disputes` → 404.
- `type`: `DISPUTE` (dyskusja) / `CLAIM` (reklamacja). Statusy widziane: `DISPUTE_CLOSED`, `CLAIM_ACCEPTED`;
  w kodzie otwarte to `DISPUTE_ONGOING`, `DISPUTE_UNRESOLVED`, `CLAIM_SUBMITTED` (`dyskusje.js:18`).
- **Termin jest:** `currentState.statusDueDate` (oba typy), dla `CLAIM` także `decisionDueDate`.
  `currentState.chatActive: boolean` — odpowiadać wolno tylko przy `true`.
- Czat: `GET /sale/issues/{id}/chat` → `{ chat: [{ id, text, attachments[{fileName, url}], author{login, role},
  createdAt }] }`. Role: `BUYER`, `SELLER`, `ADMIN` (doradca Allegro, `login: null`), `SYSTEM`.
  **Kolejność nie jest stała** (jedno konto oddało rosnąco, drugie malejąco) — zawsze sortuj po `createdAt`.
- Format `url` załącznika w czacie sprawy **niezmierzony** (w pliku zmyślony) — sprawdź na pierwszej prawdziwej
  sprawie albo w sandboksie Allegro.
- **Niesprawdzone:** wysyłka w sprawie (`POST /sale/issues/{id}/message`, załącznik przez `/sale/issues/attachments`)
  — według dokumentacji Allegro; dowód tylko w sandboksie Allegro, na prawdziwym koncie dopiero przy pierwszej
  sprawie.
