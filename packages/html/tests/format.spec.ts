import type { LanguageServiceContext } from '@volar/language-service';
import { expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { create } from '..';

async function format(text: string, settings?: Record<string, unknown>) {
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
		undefined,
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
