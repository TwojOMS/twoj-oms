// Granice historii raportów (tabela `granice_historii`): do którego dnia kanał liczy się z historii,
// a od którego z OMS-u. Rdzeń każdej instalacji — także bez modułu historii sprzedaży, gdzie każdy kanał
// ma granicę „oms-bez-historii”.

export function ustawGranice(db, kanal, doDnia, zrodlo, uwaga = null) {
  db.prepare(
    'INSERT INTO granice_historii (kanal, do_dnia, zrodlo, uwaga) VALUES (?,?,?,?)' +
      ' ON CONFLICT(kanal) DO UPDATE SET do_dnia = excluded.do_dnia,' +
      ' zrodlo = excluded.zrodlo, uwaga = excluded.uwaga',
  ).run(kanal, doDnia, zrodlo, uwaga);
}

export const granice = (db) =>
  new Map(
    db
      .prepare('SELECT kanal, do_dnia FROM granice_historii')
      .all()
      .map((w) => [w.kanal, w.do_dnia]),
  );

export const wszystkieGranice = (db) => db.prepare('SELECT * FROM granice_historii ORDER BY kanal').all();
