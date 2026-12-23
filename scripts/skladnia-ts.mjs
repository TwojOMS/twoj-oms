// Drzewo składni TypeScriptu dla narzędzi i strażników repo.
//
// TypeScript 7 nie ma już w głównym eksporcie API kompilatora (`ts.createSourceFile`, `ts.forEachChild`,
// `ts.createProgram`). Parser i checker działają w procesie natywnym, a z JS rozmawia się przez
// `typescript/sync`; węzły, strażniki `is*` i skaner są w `typescript/ast`. Ten moduł daje obiekt `ts`
// z tym podzbiorem dawnego API, którego używają skrypty i testy, żeby sprawdzały to samo co wcześniej:
//
// - `forEachChild` pomija węzły dorobione przez parser z typów JSDoc w plikach JS (flaga `Reparsed`)
//   i rzut `/** @type {T} */ (x)` pokazuje jak dawniej — jako samo `x` w nawiasie, bez `x as T`.
//   Komentarze JSDoc są nadal dostępne przez `wezel.jsDoc`. Pomija też puste miejsca we wzorcu `[, b]`.
// - nazwy strażników, które w nowym API brzmią inaczej, mają tu dawne aliasy.
import * as ast from 'typescript/ast';
import { API, ModuleKind, ScriptKind, ScriptTarget, SymbolFlags } from 'typescript/sync';

/** @type {API | undefined} */
let api;

/** Jedno połączenie z procesem kompilatora na cały proces Node; kończy się razem z nim. */
export function polaczenie() {
  api ??= new API();
  return api;
}

const DOROBIONY = ast.NodeFlags.Reparsed;

/** Rzut z JSDoc: `x as T` albo `x satisfies T`, którego typ pochodzi z komentarza, a nie z kodu. */
function rzutZJsDoc(wezel) {
  return (ast.isAsExpression(wezel) || ast.isSatisfiesExpression(wezel)) && (wezel.type.flags & DOROBIONY) !== 0;
}

/** Pominięty element `[, b]` we wzorcu tablicy: dawniej `OmittedExpression`, teraz `BindingElement` bez nazwy. */
function dziuraWzorca(wezel) {
  return ast.isBindingElement(wezel) && wezel.name === undefined;
}

/** Dzieci węzła w kolejności źródła, jak dawne `ts.forEachChild`: pierwszy prawdziwy wynik przerywa obchód. */
function forEachChild(wezel, odwiedz) {
  return wezel.forEachChild((dziecko) => {
    if ((dziecko.flags & DOROBIONY) !== 0 || dziuraWzorca(dziecko)) return undefined;
    let widoczne = dziecko;
    while (rzutZJsDoc(widoczne)) widoczne = widoczne.expression;
    return odwiedz(widoczne);
  });
}

/**
 * Drzewo jednego pliku (z rodzicami i tekstem). Rodzaj pliku bez `scriptKind` wynika z rozszerzenia nazwy.
 * Drugi i trzeci argument zostały dla zgodności wywołań — nowy parser zawsze czyta najnowszą składnię
 * i zawsze ustawia `parent`.
 */
function createSourceFile(nazwa, tekst, _cel, _rodzice, scriptKind) {
  const opcje = scriptKind === undefined ? undefined : { scriptKind };
  return polaczenie().createSourceFile(nazwa, tekst, opcje).sourceFile;
}

const ts = {
  ...ast,
  ModuleKind,
  ScriptKind,
  ScriptTarget,
  SymbolFlags,
  createSourceFile,
  forEachChild,
  polaczenie,
  isStringLiteralLike: ast.isStringLiteralLikeNode,
  isParameter: ast.isParameterDeclaration,
  isMethodSignature: ast.isMethodSignatureDeclaration,
  isPropertySignature: ast.isPropertySignatureDeclaration,
  isTypeAssertionExpression: ast.isTypeAssertion,
};

export default ts;
