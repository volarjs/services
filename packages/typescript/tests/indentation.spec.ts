import { afterEach, expect, test } from 'vitest';
import { createService } from './service';

const text = `export function area(radius: number) {
	return 3 * radius * radius;
}
`;
let service: ReturnType<typeof createService>;

afterEach(() => service.languageService.dispose());

async function extract(
	settings?: Record<string, unknown>,
	formattingOptions?: { insertSpaces: boolean; tabSize: number },
) {
	service = createService('test.ts', text, settings);
	const { document, languageService, uri } = service;
	if (formattingOptions) {
		await languageService.getDocumentFormattingEdits(uri, formattingOptions, undefined, undefined);
	}
	const start = text.indexOf('3 * radius * radius');
	const actions = await languageService.getCodeActions(
		uri,
		{ start: document.positionAt(start), end: document.positionAt(text.indexOf(';')) },
		{ diagnostics: [], only: ['refactor.extract'] },
	);
	const { edit } = await languageService.resolveCodeAction(
		actions!.find(({ title }) => title === 'Extract to function in module scope')!,
	);
	const [change] = edit!.documentChanges!;
	const added = 'edits' in change ? change.edits.map(edit => 'newText' in edit ? edit.newText : '').join('\n') : '';
	return /\{\n(\s*)return/.exec(added)?.[1];
}

test('the code of an action has the indentation of the editor', async () => {
	expect(await extract()).toBe('    ');
	expect(await extract({ 'editor.insertSpaces': true, 'editor.tabSize': 2 })).toBe('  ');
	expect(await extract({ 'editor.insertSpaces': false, 'editor.tabSize': 8 })).toBe('\t');
});

test('the indentation that the editor formats with is the one of the file', async () => {
	expect(await extract({ 'editor.insertSpaces': false }, { insertSpaces: true, tabSize: 3 })).toBe('   ');
});
