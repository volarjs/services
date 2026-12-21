import type { DocumentSymbol, LanguageServiceContext } from '@volar/language-service';
import { describe, expect, test } from 'vitest';
import * as html from 'vscode-html-languageservice';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { create } from '..';

const definition = `mixin item(x)
  li.row
    a(href="/x") link
    block
`;
const context = {
	env: { workspaceFolders: [] },
	disabledEmbeddedDocumentUris: new Map(),
	decodeEmbeddedDocumentUri: () => undefined,
} as unknown as LanguageServiceContext;
const token = {} as never;

function open(pugCode: string) {
	const service = create().create(context);
	const document = TextDocument.create('file:///a.pug', 'jade', 0, pugCode);
	const positionOf = (text: string) => document.positionAt(pugCode.indexOf(text) + 1);
	/** The pug code of `range`, without the space around it. */
	const textOf = (range: html.Range) => document.getText(range).trim();
	const outline = (symbols: DocumentSymbol[]): unknown[] =>
		symbols.map(symbol => [symbol.name, textOf(symbol.range), outline(symbol.children ?? [])]);

	return {
		positionOf,
		textOf,
		links: async () => (await service.provideDocumentLinks!(document, token))!,
		outline: async () => outline((await service.provideDocumentSymbols!(document, token))!),
		hover: async (text: string) => (await service.provideHover!(document, positionOf(text), token))?.range,
		highlights: async (text: string) =>
			(await service.provideDocumentHighlights!(document, positionOf(text), token))!.map(({ range }) => range),
		diagnostics: async () => (await service.provideDiagnostics!(document, token))!,
		tags() {
			const pugLs = service.provide['pug/languageService']();
			const scanner = pugLs.createScanner(service.provide['pug/pugDocument'](document)!)!;
			const tags: string[] = [];
			for (let type = scanner.scan(); type !== html.TokenType.EOS; type = scanner.scan()) {
				if (type === html.TokenType.StartTag) {
					tags.push(pugCode.slice(scanner.getTokenOffset()));
				}
			}
			return tags.map(tag => /^\w*/.exec(tag)![0]);
		},
	};
}

describe.each([0, 1, 3])('a mixin that is called %i times', count => {
	const call = '    +item(1)\n      b in\n';
	const pugCode = `${definition}ul\n  em\n${call.repeat(count)}  p end\n`;
	const pug = open(pugCode);

	test('has its links once', async () => {
		expect((await pug.links()).map(({ range }) => pug.textOf(range))).toEqual(['/x']);
	});

	test('has its symbols once, where they are written', async () => {
		// an element starts where the one before it ends, as its `<` is where the end tag of that one is
		const calls = Array.from({ length: count }, (_, i) => ['b', i ? '+item(1)\n      b in' : 'b in', []]);
		const em = `em\n${call.repeat(count)}`.trim();
		expect(await pug.outline()).toEqual([
			['li.row', 'li.row\n    a(href="/x") link', [['a', 'a(href="/x") link', []]]],
			['ul', `block\nul\n  ${em}\n  p end`, [['em', em, calls], ['p', 'p end', []]]],
		]);
	});

	test('has its tags scanned once, in the order of the pug code', () => {
		expect(pug.tags()).toEqual(['li', 'a', 'ul', 'em', ...Array.from({ length: count }, () => 'b'), 'p']);
	});

	test('has its hover and highlights', async () => {
		const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 4 } };
		expect(await pug.hover('li.row')).toEqual(range);
		expect(await pug.highlights('li.row')).toEqual([range]);
	});
});

test('mixins beyond the limit of muggle-pug are an error, and have their results', async () => {
	let pugCode = 'mixin m0\n  a(href="/0")\n    block\n';
	for (let i = 1; i <= 15; i++) {
		pugCode += `mixin m${i}\n  +m${i - 1}\n    i\n  +m${i - 1}\n    a(href="/${i}")\n`;
	}
	const pug = open(pugCode + '+m15\n');
	const errors = await pug.diagnostics();
	expect(errors.map(({ code }) => code)).toEqual(['MUGGLE_PUG:MIXIN_REPEATS']);
	expect(pugCode.split('\n')[errors[0].range.start.line].slice(errors[0].range.start.character)).toMatch(
		/^(\+m|block)/,
	);
	expect((await pug.links()).map(({ range }) => pug.textOf(range))).toEqual(
		Array.from({ length: 16 }, (_, i) => `/${i}`),
	);
});

test('an element has the mixin that is defined in it', async () => {
	const pug = open('div\n  mixin item\n    p a\n');
	expect(await pug.outline()).toEqual([['div', 'div\n  mixin item\n    p a', [['p', 'p a', []]]]]);
});
