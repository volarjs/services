import type { LanguageServiceContext } from '@volar/language-service';
import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { create } from '..';

const format = async (text: string, level: number, initialIndentLevel: number) => {
	const instance = create().create({ env: { workspaceFolders: [] } } as unknown as LanguageServiceContext);
	const document = TextDocument.create('file:///a.css', 'css', 0, text);
	const edits = await instance.provideDocumentFormattingEdits!(
		document,
		{ start: document.positionAt(0), end: document.positionAt(text.length) },
		{ tabSize: 4, insertSpaces: false },
		{ level, initialIndentLevel },
		undefined!,
	);
	return TextDocument.applyEdits(document, edits ?? []);
};

describe('the text of an embedded style', () => {
	it.each<[title: string, text: string, initialIndentLevel: number, formatted: string]>([
		['on the line of its tag', 'a{b:c}', 0, '\na {\n\tb: c\n}\n'],
		['with a blank in front', ' a{b:c}', 0, '\na {\n\tb: c\n}\n'],
		['on its own lines', '\na{b:c}\n', 0, '\na {\n\tb: c\n}\n'],
		['at the first level', '\na{b:c}\n', 1, '\n\ta {\n\t\tb: c\n\t}\n'],
		['at the first level, with an indented closing tag', '\na{b:c}\n\t', 1, '\n\ta {\n\t\tb: c\n\t}\n'],
		['at the second level', 'a{b:c}', 2, '\n\t\ta {\n\t\t\tb: c\n\t\t}\n\t'],
		['with a comment of several lines', '\n/* x\n     y */\n', 1, '\n\t/* x\n     y */\n'],
		['empty', '', 1, ''],
		['blank', '\n', 0, ''],
	])('is on lines of its own, with the indentation that it is given: %s', async (_title, text, level, formatted) => {
		expect(await format(text, 1, level)).toBe(formatted);
	});
});
