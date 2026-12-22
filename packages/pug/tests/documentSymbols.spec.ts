import type { DocumentSymbol, LanguageServiceContext } from '@volar/language-service';
import { expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { create } from '..';

const context = { env: { workspaceFolders: [] } } as unknown as LanguageServiceContext;

/** The outline of `pugCode`: the name of each symbol, the text it covers and the symbols in it. */
async function outline(pugCode: string) {
	const document = TextDocument.create('file:///a.pug', 'jade', 0, pugCode);
	const symbols = (await create().create(context).provideDocumentSymbols!(document, {} as never))!;
	const toOutline = (symbols: DocumentSymbol[]): unknown[] =>
		symbols.map(({ name, range, children }) => [name, document.getText(range), toOutline(children ?? [])]);
	return toOutline(symbols as DocumentSymbol[]);
}

test('a symbol starts where its element does, not at the end of the element before it', async () => {
	expect(
		await outline(`header one

ul
  li.a
    b
  if x
    li#b two
  .c three
`),
	).toEqual([
		['header', 'header one', []],
		['ul', 'ul\n  li.a\n    b\n  if x\n    li#b two\n  .c three', [
			['li.a', 'li.a\n    b', [['b', 'b', []]]],
			['li#b', 'li#b two', []],
			['div.c', '.c three', []],
		]],
	]);
});
