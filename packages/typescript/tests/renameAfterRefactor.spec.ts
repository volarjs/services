import type { CodeAction } from '@volar/language-service';
import { afterEach, expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { createService } from './service';

const area = `
export function area(radius: number) {
	return 3 * radius * radius;
}

export function other() {}
`;
let service: ReturnType<typeof createService>;

afterEach(() => service.languageService.dispose());

async function refactor(fileName: string, text: string, title: string) {
	service = createService(fileName, text);
	const { document, languageService, uri } = service;
	const start = text.indexOf('3 * radius * radius');
	const actions = await languageService.getCodeActions(
		uri,
		{ start: document.positionAt(start), end: document.positionAt(start + '3 * radius * radius'.length) },
		{ diagnostics: [], only: ['refactor.extract'] },
	);
	return await languageService.resolveCodeAction(actions!.find(action => action.title === title)!);
}

/** The line that the rename starts in once the editor has made the edits, with `|` where it starts. */
function getRenameLine({ edit, command }: CodeAction) {
	const { document, uri } = service;
	const [change] = edit!.documentChanges!;
	if (!('edits' in change)) {
		throw new Error('the action edits no file');
	}
	const [renameUri, { line, character }] = command!.arguments!;
	expect([change.textDocument.uri, renameUri]).toEqual([uri.toString(), uri.toString()]);
	const text = TextDocument.applyEdits(document, change.edits as any).split('\n')[line];
	return (text.slice(0, character) + '|' + text.slice(character)).trim();
}

for (
	const [fileName, text] of [
		['test.ts', area],
		['test.host', `<h1>\ntitle\n</h1>\n<script>${area}</script>\n`],
	]
) {
	test(`${fileName}: the rename starts after the edits before it`, async () => {
		const action = await refactor(fileName, text, 'Extract to constant in enclosing scope');
		expect(getRenameLine(action)).toBe('return |newLocal;');
	});

	test(`${fileName}: the rename starts before the edits after it`, async () => {
		const action = await refactor(fileName, text, 'Extract to function in module scope');
		expect(getRenameLine(action)).toBe('return |newFunction(radius);');
	});
}

test('no rename if the refactoring has no place in the file of the user', async () => {
	const text = '<script>\ndeclare const radius: number;\nconst area = 3 * radius * radius;\n</script>\n';
	// TypeScript puts the function at the end of its text, which is not from the file
	const action = await refactor('test.host', text, 'Extract to function in module scope');
	expect([action.edit, action.command]).toEqual([undefined, undefined]);
});
