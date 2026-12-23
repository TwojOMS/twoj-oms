// KAZDY zapis przy odswiezaniu oslaniamy OSOBNO. Zmierzone na bazie oddajacej SQLITE_FULL:
// nieoslonietym zapisem karta przestawala sie otwierac DOKLADNIE wtedy, gdy ktos probowal
// diagnozowac awarie. Nieudany zapis nie ma tu ratunku (log padnie z tego samego powodu),
// wiec go odpuszczamy — nieodswiezony stan jest niepomiernie znosniejszy niz HTTP 500.
export const zapiszLubOdpusc = (operacja) => {
  try {
    operacja();
    return true;
  } catch {
    return false;
  }
};
