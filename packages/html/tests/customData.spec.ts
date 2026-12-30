import type { LanguageServiceContext } from '@volar/language-service';
import { expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { create } from '..';

const data = (name: string) => JSON.stringify({ version: 1.1, tags: [{ name, attributes: [] }] });
const files: Record<string, string> = {
	'file:///workspace/data/mine.json': data('x-mine'),
	'file:///extensions/data.json': data('x-extension'),
};

async function complete(customData: unknown, workspaceFolders = ['file:///workspace']) {
	const service = create().create(
		{
			env: {
				workspaceFolders: workspaceFolders.map(folder => URI.parse(folder)),
				getConfiguration: async section => section === 'html.customData' ? customData : undefined,
				fs: { readFile: uri => files[uri.toString()], stat: () => undefined, readDirectory: () => [] },
			},
		} as LanguageServiceContext,
	);
	const document = TextDocument.create('file:///workspace/a.html', 'html', 0, '<');
	const list = await service.provideCompletionItems!(
		document,
		{ line: 0, character: 1 },
		{ triggerKind: 1 },
		undefined as never,
	);
	return list!.items.map(item => item.label).filter(label => label.startsWith('x-'));
}

test('the setting names files with a path in the workspace or with a URI', async () => {
	expect(await complete(['./data/mine.json', 'file:///extensions/data.json'])).toEqual(['x-mine', 'x-extension']);
	expect(await complete(['file:///extensions/data.json'], [])).toEqual(['x-extension']);
});

test('no setting, as the clients answer it, gives no data', async () => {
	for (const setting of [undefined, null, [], [null]]) {
		expect(await complete(setting)).toEqual([]);
	}
});
