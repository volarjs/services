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
const laterScript = `\n\n// longer${script.replace('string', 'boolean')}`;
/** What an editor asks about a file while the user goes on typing. Each has an answer with places in it. */
const requests: Record<string, (languageService: LanguageService, uri: URI, position: Position) => Promise<unknown>> = {
	diagnostics: (languageService, uri) => languageService.getDiagnostics(uri),
	hover: (languageService, uri, position) => languageService.getHover(uri, position),
	definition: (languageService, uri, position) => languageService.getDefinition(uri, position),
	references: (languageService, uri, position) =>
		languageService.getReferences(uri, position, { includeDeclaration: true }),
	highlights: (languageService, uri, position) => languageService.getDocumentHighlights(uri, position),
	'rename range': (languageService, uri, position) => languageService.getRenameRange(uri, position),
	'rename edits': (languageService, uri, position) => languageService.getRenameEdits(uri, position, 'newName'),
	'code actions': (languageService, uri, start) =>
		languageService.getCodeActions(
			uri,
			{ start, end: { line: start.line, character: start.character + 'getArea({ area: 1 })'.length } },
			{ diagnostics: [], only: ['refactor.extract'] },
		),
	'semantic tokens': async (languageService, uri) =>
		(await languageService.getSemanticTokens(uri, undefined, languageService.semanticTokenLegend))?.data,
	'call hierarchy': (languageService, uri, position) => languageService.getCallHierarchyItems(uri, position),
};
let service: ReturnType<typeof createService>;

afterEach(() => service.languageService.dispose());

async function ask(request: typeof requests[string]) {
	const { document, languageService, uri } = service;
	const answer = await request(languageService, uri, document.positionAt(document.getText().indexOf('getArea({')));
	return Array.isArray(answer) && !answer.length ? undefined : answer;
}

for (
	const [fileName, before, after] of [
		['test.ts', '', ''],
		['test.host', '<h1>title</h1>\n<script>', '</script>\n'],
	]
) {
	describe(fileName, () => {
		for (const [name, request] of Object.entries(requests)) {
			test(`${name}: no answer if TypeScript has a later version`, async () => {
				service = createService(fileName, before + script + after);
				service.nextSync = () => service.edit(before + laterScript + after);
				await expect(ask(request)).rejects.toMatchObject({ code: -32801 }); // `ContentModified`: the editor asks again
				expect(await ask(request)).toBeDefined();
			});
		}
	});
}

test('an edit outside of the code of TypeScript takes no answer away', async () => {
	for (const [name, request] of Object.entries(requests)) {
		const text = `<h1>title</h1>\n<script>${script}</script>\n`;
		service = createService('test.host', text);
		const answer = await ask(request);
		expect(answer, name).toBeDefined();
		service.languageService.dispose();

		service = createService('test.host', text);
		service.nextSync = () => service.edit(text.replace('title', 'longer\ntitle'));
		expect(await ask(request), name).toEqual(answer);
		service.languageService.dispose();
	}
});

test('a refactoring is not made in another version than it was offered for', async () => {
	service = createService('test.ts', script);
	const [action] = await ask(requests['code actions']) as any[];
	service.edit(laterScript);
	await expect(service.languageService.resolveCodeAction(action)).rejects.toThrow('was edited');
});
