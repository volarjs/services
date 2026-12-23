import type { LanguageServiceContext } from '@volar/language-service';
import * as ts from 'typescript';
import { expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { create } from '../lib/plugins/syntactic';

const service = create(ts).create({ env: {} } as LanguageServiceContext);
let version = 0;
const open = (languageId: string, text: string) =>
	TextDocument.create('file:///a.vue.script', languageId, version++, text);

async function format(document: TextDocument) {
	const end = document.positionAt(document.getText().length);
	const edits = await service.provideDocumentFormattingEdits!(
		document,
		{ start: { line: 0, character: 0 }, end },
		{ tabSize: 4, insertSpaces: false },
		undefined,
		undefined as never,
	);
	return TextDocument.applyEdits(document, edits!);
}

test('a script is read in the language that it has now', async () => {
	expect(await format(open('javascript', 'let a=1'))).toBe('let a = 1');
	expect(await format(open('typescript', 'let a=b<{\nc:1\n}>()'))).toBe('let a = b<{\n\tc: 1\n}>()');
	expect(await format(open('typescriptreact', 'let a=<b>c=d</b>'))).toBe('let a = <b>c=d</b>');
});

test('a document is read again after a later one with its URI', async () => {
	const document = open('typescript', 'let a=1');
	expect(await format(document)).toBe('let a = 1');
	expect(await format(open('typescript', 'if(b){\nc=1\n}'))).toBe('if (b) {\n\tc = 1\n}');
	expect(await format(document)).toBe('let a = 1');
});
