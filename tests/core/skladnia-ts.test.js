// Drzewo składni dla narzędzi repo ma ten sam kształt co w dawnym API kompilatora:
// bez węzłów dorobionych z JSDoc, z rzutem JSDoc jako samym wyrażeniem w nawiasie i bez dziur wzorca.
import { describe, it, expect } from 'vitest';
import ts from '../../scripts/skladnia-ts.mjs';

/** Rodzaje węzłów w kolejności obchodu `ts.forEachChild`, z wcięciem o głębokość. */
function obchod(nazwa, tekst, rodzaj) {
  const zrodlo = ts.createSourceFile(nazwa, tekst, ts.ScriptTarget.Latest, true, rodzaj);
  const wynik = [];
  const odwiedz = (wezel, glebokosc) => {
    wynik.push('  '.repeat(glebokosc) + ts.SyntaxKind[wezel.kind]);
    ts.forEachChild(wezel, (dziecko) => odwiedz(dziecko, glebokosc + 1));
  };
  odwiedz(zrodlo, 0);
  return { zrodlo, wynik };
}

describe('drzewo składni narzędzi', () => {
  it('rzut JSDoc w pliku JS to samo wyrażenie w nawiasie, bez typu z komentarza', () => {
    const { wynik } = obchod('a.js', 'const a = /** @type {number} */ (b);\n');
    expect(wynik).toEqual([
      'SourceFile',
      `  ${ts.SyntaxKind[ts.SyntaxKind.VariableStatement]}`,
      '    VariableDeclarationList',
      '      VariableDeclaration',
      '        Identifier',
      '        ParenthesizedExpression',
      '          Identifier',
      '  EndOfFile',
    ]);
  });

  it('`as` napisane w kodzie TS zostaje', () => {
    const { wynik } = obchod('a.ts', 'const a = (b as number);\n', ts.ScriptKind.TS);
    expect(wynik).toContain('          AsExpression');
    expect(wynik).toContain('            NumberKeyword');
  });

  it('typy z JSDoc są tylko w komentarzu, a pominięte miejsce wzorca nie jest węzłem', () => {
    const tekst = "/** @param {import('./b.js').B} x */\nfunction f(x) { const [, y] = x; return y; }\n";
    const { zrodlo, wynik } = obchod('a.js', tekst);
    expect(wynik.filter((w) => w.trim() === ts.SyntaxKind[ts.SyntaxKind.ImportType])).toEqual([]);
    expect(wynik.filter((w) => w.trim() === ts.SyntaxKind[ts.SyntaxKind.BindingElement])).toHaveLength(1);
    const importy = [];
    const wJsDoc = (wezel) => {
      if (ts.isImportTypeNode(wezel)) importy.push(wezel.argument.literal.text);
      ts.forEachChild(wezel, wJsDoc);
    };
    for (const komentarz of zrodlo.statements[0].jsDoc ?? []) wJsDoc(komentarz);
    expect(importy).toEqual(['./b.js']);
  });

  it('dawne nazwy strażników działają', () => {
    const { zrodlo } = obchod(
      'a.ts',
      'interface I { m(): void; p: string }\nfunction g(q = <number>1) {}\n',
      ts.ScriptKind.TS,
    );
    const [interfejs, funkcja] = zrodlo.statements;
    expect(ts.isMethodSignature(interfejs.members[0])).toBe(true);
    expect(ts.isPropertySignature(interfejs.members[1])).toBe(true);
    expect(ts.isParameter(funkcja.parameters[0])).toBe(true);
    expect(ts.isTypeAssertionExpression(funkcja.parameters[0].initializer)).toBe(true);
    expect(ts.isStringLiteralLike(ts.createSourceFile('b.js', '`x`').statements[0].expression)).toBe(true);
  });
});
