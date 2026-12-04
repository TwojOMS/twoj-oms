import { afterEach, beforeEach, expect, it } from 'vitest';
import { wykonajMigracje } from '../../../src/core/baza.ts';
import { modulWiadomosci } from '../../../src/moduly/wiadomosci/modul.ts';
import { statystykiRozmow } from '../../../src/moduly/wiadomosci/services/statystyki-rozmow.js';
import { oznaczWyslane, zapiszDowod, zapiszWatek, zapiszWiadomosci } from '../../../src/oms/db/allegro-watki.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';

let db;

beforeEach(() => {
  db = openOmsDb(':memory:');
  wykonajMigracje(db, [modulWiadomosci]);
});

afterEach(() => db.close());

it('uwzględnia najdłużej czekającą rozmowę z zakładki Po autoresponderze', () => {
  const kanal = 'allegro_polcien';
  const teraz = new Date('2026-03-29T12:00:00Z');
  const czekaOd = '2026-03-29T06:00:00Z';
  const wyslana = '2026-03-29T07:00:00Z';
  const mlodsza = '2026-03-29T10:00:00Z';

  // Lustro wątków ma już stan po formule, ale historia wiadomości jeszcze jej nie zawiera.
  zapiszWatek(db, { kanal, threadId: 'po-formule', lastMessageDateTime: wyslana, ostatniaOdKupujacego: false });
  zapiszWiadomosci(db, kanal, 'po-formule', [{ id: 'pytanie', createdAt: czekaOd, author: { isInterlocutor: true } }]);
  const dowod = zapiszDowod(db, { kanal, threadId: 'po-formule', rodzaj: 'formulka', tresc: 'Wrócimy rano.' }, wyslana);
  oznaczWyslane(db, dowod.id, wyslana);

  zapiszWatek(db, { kanal, threadId: 'bez-odpowiedzi', lastMessageDateTime: mlodsza, ostatniaOdKupujacego: true });
  zapiszWiadomosci(db, kanal, 'bez-odpowiedzi', [
    { id: 'pytanie', createdAt: mlodsza, author: { isInterlocutor: true } },
  ]);

  expect(statystykiRozmow(db, { teraz, od: '2026-03-29', do: '2026-03-29' }).teraz.najdluzej).toBe('6 h');
});

function watek(id, pytanie, odpowiedz) {
  zapiszWiadomosci(db, 'allegro_polcien', id, [
    { id: 'pytanie', createdAt: pytanie, author: { isInterlocutor: true } },
    { id: 'odpowiedz', createdAt: odpowiedz, author: { isInterlocutor: false } },
  ]);
}

it('liczy medianę w dobie warszawskiej także w dniu zmiany czasu', () => {
  watek('w-polnoc', '2026-03-28T23:00:00Z', '2026-03-29T00:00:00Z');
  watek('przed-polnoca', '2026-03-29T18:59:59.999Z', '2026-03-29T21:59:59.999Z');
  watek('przed-oknem', '2026-03-28T20:59:59.999Z', '2026-03-28T22:59:59.999Z');
  watek('z-odpowiedzia-po-oknie', '2026-03-29T21:00:00Z', '2026-03-29T22:00:00Z');
  watek('stary-watek', '2026-03-25T10:00:00Z', '2026-03-25T11:00:00Z');

  expect(statystykiRozmow(db, { teraz: new Date('2026-03-30T12:00:00Z'), od: '2026-03-29', do: '2026-03-29' })).toEqual(
    {
      teraz: { najdluzej: '—', ponadDobe: 0, zTerminem: 0 },
      mediana: '2 h',
      oknoOd: '2026-03-28T23:00:00.000Z',
      oknoDo: '2026-03-29T21:59:59.999Z',
    },
  );
});

it('ucina pomiar w chwili odczytu i pomija przyszły zakres', () => {
  const teraz = new Date('2026-03-29T12:00:00Z');
  watek('w-oknie', '2026-03-29T09:00:00Z', teraz.toISOString());
  watek('z-przyszla-odpowiedzia', '2026-03-29T11:00:00Z', '2026-03-29T12:01:00Z');
  watek('przyszly', '2026-03-30T08:00:00Z', '2026-03-30T09:00:00Z');

  expect(statystykiRozmow(db, { teraz, od: '2026-03-29', do: '2026-03-30' })).toMatchObject({
    mediana: '3 h',
    oknoDo: teraz.toISOString(),
  });
  expect(statystykiRozmow(db, { teraz, od: '2026-03-30', do: '2026-03-30' }).mediana).toBe('—');
});
