import { createLanguageService, type LanguagePlugin, SpanMapKind, type VirtualCode } from '@volar/language-service';
import { expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { create } from '..';

/**
 * A host language whose files embed Markdown blocks between `---md` and `---` lines.
 */
const hostPlugin: LanguagePlugin = {
	createVirtualCode(_fileName, text) {
		const embeddedCodes: VirtualCode[] = [];
		const blockRe = /---md\n([\s\S]*?)---/g;
		let match: RegExpExecArray | null;
		while ((match = blockRe.exec(text))) {
			const content = match[1];
			const offset = match.index + '---md\n'.length;
			embeddedCodes.push({
				id: 'md' + embeddedCodes.length,
				languageId: 'markdown',
				text: content,
				mappings: [{
					virtualStart: 0,
					virtualEnd: content.length,
					originalStart: offset,
					originalEnd: offset + content.length,
					kind: SpanMapKind.Verbatim,
				}],
			});
		}
		return {
			id: 'root',
			languageId: 'host',
			text,
			mappings: [],
			embeddedCodes,
		};
	},
};

function setup(text: string) {
	const uri = URI.parse('file:///workspace/test.host');
	const document = TextDocument.create(uri.toString(), 'host', 0, text);
	const service = createLanguageService(
		{
			getDocument: id => id.toString() === uri.toString() ? document : undefined,
			getLanguagePlugin: ({ languageId }) => languageId === 'host' ? hostPlugin : undefined,
		},
		[create()],
		{
			workspaceFolders: [URI.parse('file:///workspace')],
			fs: {
				stat: () => undefined,
				readDirectory: () => [['other.md', 1]],
				readFile: () => '# On Disk\n',
			},
		},
	);
	return { service, uri };
}

function positionAt(text: string, offset: number) {
	const lines = text.slice(0, offset).split('\n');
	return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

async function anchorCompletions(text: string) {
	const { service, uri } = setup(text);
	const offset = text.indexOf('](#') + 3;
	const list = await service.getCompletionItems(uri, positionAt(text, offset));
	return list.items.map(item => item.label).sort();
}

test('same-file anchor completions in an embedded Markdown document', async () => {
	const text = 'host\n---md\n# Hello World\n\n[link](#)\n---\n';
	expect(await anchorCompletions(text)).toContain('#hello-world');
});

test('same-file anchor completions include headers of every Markdown block of the file', async () => {
	const text = 'host\n---md\n# First\n---\nhost\n---md\n# Second\n\n[link](#)\n---\n';
	const labels = await anchorCompletions(text);
	expect(labels).toContain('#first');
	expect(labels).toContain('#second');
});

test('headers of a Markdown file that is not open are symbols of the workspace', async () => {
	const { service } = setup('host');
	const symbols = await service.getWorkspaceSymbols('');
	expect(symbols.map(({ name, location }) => [name, location.uri])).toEqual([
		['# On Disk', 'file:///workspace/other.md'],
	]);
});
