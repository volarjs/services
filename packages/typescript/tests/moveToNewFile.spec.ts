import { afterEach, expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { createService } from './service';

const code = `
import './other';
const factor = 3;
area(factor);
export function area(radius: number) {
	return factor * radius;
}
export const last = area(factor);
`;
let service: ReturnType<typeof createService>;

afterEach(() => service.languageService.dispose());

async function moveToNewFile(fileName: string, text: string, selected: string) {
	service = createService(fileName, text);
	const { document, languageService, uri } = service;
	const start = text.indexOf(selected);
	const actions = await languageService.getCodeActions(
		uri,
		{ start: document.positionAt(start), end: document.positionAt(start + selected.length) },
		{ diagnostics: [], only: ['refactor.move'] },
	);
	const { edit } = await languageService.resolveCodeAction(
		actions!.find(({ title }) => title === 'Move to a new file')!,
	);
	const files: Record<string, string> = {};
	for (const change of edit?.documentChanges ?? []) {
		if ('edits' in change) {
			const before = change.textDocument.uri === uri.toString() ? document : TextDocument.create('', '', 0, '');
			files[change.textDocument.uri] = TextDocument.applyEdits(before, change.edits as any);
		}
	}
	return files;
}

for (
	const [fileName, text] of [
		['test.ts', code],
		['test.host', `<h1></h1>\n<script>${code}</script>\n`],
	]
) {
	test(`${fileName}: the statement moves to a file with its name`, async () => {
		const files = await moveToNewFile(
			fileName,
			text,
			'export function area(radius: number) {\n\treturn factor * radius;\n}',
		);
		const { 'file:///workspace/area.ts': newFile, [service.uri.toString()]: oldFile } = files;
		expect(newFile).toMatch(/^import { factor } from ["']\.\/test(\.host)?["'];$/m);
		expect(newFile).toContain('export function area(radius: number) {');
		expect(oldFile).toMatch(/^import { area } from ["']\.\/area["'];$/m);
		expect(oldFile).toContain('export const factor = 3;');
		expect(oldFile).not.toContain('function area');
	});

	test(`${fileName}: a statement without a name moves too`, async () => {
		expect(Object.keys(await moveToNewFile(fileName, text, 'area(factor);'))).toContain('file:///workspace/newFile.ts');
	});
}
