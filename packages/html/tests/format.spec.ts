import type { EmbeddedCodeFormattingOptions, LanguageServiceContext } from '@volar/language-service';
import { expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { create } from '..';

async function format(text: string, settings?: Record<string, unknown>, codeOptions?: EmbeddedCodeFormattingOptions) {
	const service = create().create(
		{
			env: { getConfiguration: async section => section === 'html.format' ? settings : undefined },
		} as LanguageServiceContext,
	);
	const document = TextDocument.create('file:///a.html', 'html', 0, text);
	const edits = await service.provideDocumentFormattingEdits!(
		document,
		{ start: document.positionAt(0), end: document.positionAt(text.length) },
		{ tabSize: 4, insertSpaces: false },
		codeOptions,
		undefined as never,
	);
	return TextDocument.applyEdits(document, edits!);
}

const kept = {
	pre: '<pre>x\n  y\nz</pre>',
	textarea: '<textarea>x\n  y\nz</textarea>',
	code: '<code>x\n  y\nz</code>',
	script: '<script>x\n  y\nz</script>',
};
const input = (tag: keyof typeof kept) => `<div>\n${kept[tag]}\n</div>`;
const output = (tag: keyof typeof kept) => `<div>\n\t${kept[tag]}\n</div>`;

test('without a setting, the text of the tags that the formatter keeps by default is not changed', async () => {
	for (const settings of [undefined, {}, { contentUnformatted: null }]) {
		for (const tag of ['pre', 'textarea', 'script'] as const) {
			expect(await format(input(tag), settings)).toBe(output(tag));
		}
	}
});

test('a setting says for which tags the text is not changed, and a script is always one', async () => {
	for (const tag of ['code', 'script'] as const) {
		expect(await format(input(tag), { contentUnformatted: 'code' })).toBe(output(tag));
	}
	expect(await format(input('pre'), { contentUnformatted: 'code' })).not.toBe(output('pre'));
	expect(await format(input('script'), { contentUnformatted: '' })).toBe(output('script'));
	expect(await format(input('pre'), { contentUnformatted: '' })).not.toBe(output('pre'));
});

test.each<[title: string, text: string, initialIndentLevel: number, formatted: string]>([
	['an element on the line of the tag', '<div><p>a</p></div>', 0, '\n<div>\n\t<p>a</p>\n</div>\n'],
	['text on the line of the tag', 'a  b', 0, 'a b'],
	['text on a line of its own', '\na  b\n', 0, '\na b\n'],
	['at the first level', '\n<div>\na\n</div>\n', 1, '\n\t<div>\n\t\ta\n\t</div>\n'],
	['at the second level', '\n<p>a</p>', 2, '\n\t\t<p>a</p>\n\t'],
	[
		'with lines that may not move',
		'\n<pre>a\n b</pre>\n<!-- a\n b -->\n',
		1,
		'\n\t<pre>a\n b</pre>\n\t<!-- a\n b -->\n',
	],
])('embedded text has the lines that it has in an element: %s', async (_title, text, initialIndentLevel, formatted) => {
	expect(await format(text, undefined, { level: 1, initialIndentLevel })).toBe(formatted);
});
