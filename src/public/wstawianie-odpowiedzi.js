export function zakresWstawienia(szkic, wartosc, selectionStart, selectionEnd, ustawionoKursor) {
  const od = ustawionoKursor ? selectionStart : szkic.length;
  const doKonca = ustawionoKursor ? selectionEnd : od;
  const odstep = /[\p{L}\p{M}\p{N}]$/u.test(szkic.slice(0, od)) ? ' ' : '';
  return { od, do: doKonca, tekst: odstep + wartosc };
}
