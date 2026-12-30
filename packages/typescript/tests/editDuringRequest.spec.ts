import type { LanguageService } from '@volar/language-service';
import { afterEach, describe, expect, test } from 'vitest';
import type { Position } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';
import { createService } from './service';

const script = `
interface Shape { area: number }
/** the area */
function getArea(shape: Shape): number { return shape.area; }
const area: string = getArea({ area: 1 });
`;
type Request = (languageService: LanguageService, uri: URI, position: Position) => Promise<unknown>;

/** What an editor asks about a file while the user goes on typing. Each has an answer with places in it. */
const questions: Record<string, Request> = {
	completion: async (languageService, uri, { line, character }) =>
		// as at the end of the word that the user types
		(await languageService.getCompletionItems(uri, { line, character: character + 'getAr'.length })).items,
	hover: (languageService, uri, position) => languageService.getHover(uri, position),
	definition: (languageService, uri, position) => languageService.getDefinition(uri, position),
	references: (languageService, uri, position) =>
		languageService.getReferences(uri, position, { includeDeclaration: true }),
	highlights: (languageService, uri, position) => languageService.getDocumentHighlights(uri, position),
	'rename range': (languageService, uri, position) => languageService.getRenameRange(uri, position),
	'signature help': (languageService, uri, { line, character }) =>
		languageService.getSignatureHelp(uri, { line, character: character + 'getArea('.length }),
	'inlay hints': (languageService, uri, { line }) =>
		languageService.getInlayHints(uri, { start: { line: 0, character: 0 }, end: { line: line + 1, character: 0 } }),
	'semantic tokens': async (languageService, uri) =>
		(await languageService.getSemanticTokens(uri, undefined, languageService.semanticTokenLegend))?.data,
	'call hierarchy': (languageService, uri, position) => languageService.getCallHierarchyItems(uri, position),
};
/** Those whose answer is an edit, or about all that TypeScript has now. */
const others: Record<string, Request> = {
	diagnostics: (languageService, uri) => languageService.getDiagnostics(uri),
	'rename edits': (languageService, uri, position) => languageService.getRenameEdits(uri, position, 'newName'),
	'code actions': (languageService, uri, start) =>
		languageService.getCodeActions(
			uri,
			{ start, end: { line: start.line, character: start.character + 'getArea({ area: 1 })'.length } },
			{ diagnostics: [], only: ['refactor.extract'] },
		),
};
const requests = { ...questions, ...others };
let service: ReturnType<typeof createService>;

afterEach(() => service.languageService.dispose());

async function ask(request: Request) {
	const { document, languageService, uri } = service;
	const answer = await request(languageService, uri, document.positionAt(document.getText().indexOf('getArea({')));
	return Array.isArray(answer) && !answer.length ? undefined : withoutData(answer);
}

/** `data` is for the resolve requests, and has the offset that TypeScript is asked about again. */
function withoutData(answer: unknown) {
	return answer && JSON.parse(JSON.stringify(answer, (key, value) => key === 'data' ? undefined : value));
}

const settings = { typescript: { inlayHints: { parameterNames: { enabled: 'all' } } } };

for (
	const [fileName, before, after] of [
		['test.ts', '', ''],
		['test.host', '<h1>title</h1>\n<script>', '</script>\n'],
	]
) {
	describe(fileName, () => {
		const create = (laterScript?: string) => {
			service = createService(fileName, before + script + after, settings);
			if (laterScript) {
				service.nextSync = () => service.edit(before + laterScript + after);
			}
		};

		for (const [name, request] of Object.entries(questions)) {
			test(`${name}: at the places of the request if TypeScript has a later version`, async () => {
				create();
				const answer = await ask(request);
				expect(answer).toBeDefined();
				service.languageService.dispose();
				create(`\n\n// longer${script}`);
				expect(await ask(request)).toEqual(answer);
				service.languageService.dispose();
				create(`${script}// longer`);
				expect(await ask(request)).toEqual(answer);
			});
		}

		for (const [name, request] of Object.entries(others)) {
			test(`${name}: no answer if TypeScript has a later version`, async () => {
				create(`\n\n// longer${script}`);
				await expect(ask(request)).rejects.toMatchObject({ code: -32801 }); // `ContentModified`: the editor asks again
				expect(await ask(request)).toBeDefined();
			});
		}

		test('completion: for the word as it was if the user goes on typing', async () => {
			create();
			const answer = await ask(questions.completion);
			service.languageService.dispose();
			create(script.replace('getArea({', 'getArxea({'));
			expect(await ask(questions.completion)).toEqual(answer);
		});

		test('no answer about a place that the edit replaced, or with one that it made', async () => {
			create(script.replace('getArea({ area: 1 })', 'other'));
			await expect(ask(questions.hover)).rejects.toMatchObject({ code: -32801 });
			for (const name of ['definition', 'references', 'highlights', 'call hierarchy']) {
				service.languageService.dispose();
				create(`\n\n// longer${script.replace('string', 'boolean')}`);
				await expect(ask(questions[name]), name).rejects.toMatchObject({ code: -32801 });
			}
		});

		const words = ['hover', 'definition', 'references', 'highlights', 'rename range', 'call hierarchy'];
		test.each(words)('%s: no answer about a word that is another one now', async name => {
			for (const later of ['getAreas({', 'xgetArea({', 'getA({']) {
				create(script.replace('getArea({', later));
				await expect(ask(questions[name]), later).rejects.toMatchObject({ code: -32801 });
				service.languageService.dispose();
			}
			create();
		});

		test('semantic tokens: only of words that are still there', async () => {
			for (const [word, later] of [['const area', 'constarea'], ['getArea(shape', 'getAreas(shape'], ['getArea(shape', 'getA(shape']]) {
				create(script.replace(word, later));
				const lines = (before + script + after).split('\n'), data = await ask(questions['semantic tokens']) as number[];
				const words: string[] = [];
				for (let i = 0, line = 0, start = 0; i < data.length; i += 5) {
					start = data[i] ? data[i + 1] : start + data[i + 1];
					line += data[i];
					words.push(lines[line].slice(start, start + data[i + 2]));
				}
				const known = ['Shape', 'area', 'getArea', 'shape'];
				expect(words.filter(word => !known.includes(word)), later).toEqual([]);
				service.languageService.dispose();
			}
			create();
		});
	});
}

test('an edit outside of the code of TypeScript takes no answer away', async () => {
	for (const [name, request] of Object.entries(requests)) {
		const text = `<h1>title</h1>\n<script>${script}</script>\n`;
		service = createService('test.host', text, settings);
		const answer = await ask(request);
		expect(answer, name).toBeDefined();
		service.languageService.dispose();

		service = createService('test.host', text, settings);
		service.nextSync = () => service.edit(text.replace('title', 'longer\ntitle'));
		expect(await ask(request), name).toEqual(answer);
		service.languageService.dispose();
	}
});

test('a refactoring is not made in another version than it was offered for', async () => {
	service = createService('test.ts', script);
	const [action] = await others['code actions'](
		service.languageService,
		service.uri,
		service.document.positionAt(script.indexOf('getArea({')),
	) as any[];
	service.edit(`\n${script}`);
	await expect(service.languageService.resolveCodeAction(action)).rejects.toThrow('was edited');
});
