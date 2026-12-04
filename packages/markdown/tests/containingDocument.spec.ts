import {
	type CodeInformation,
	createLanguage,
	createLanguageService,
	type LanguagePlugin,
	type VirtualCode,
} from '@volar/language-service';
import { expect, test } from 'vitest';
import { URI } from 'vscode-uri';
import { create } from '..';

const allFeatures: CodeInformation = {
	completion: true,
	format: true,
	navigation: true,
	semantic: true,
	structure: true,
	verification: true,
};

/**
 * A host language whose files embed Markdown blocks between `---md` and `---` lines.
 */
const hostPlugin: LanguagePlugin<URI> = {
	getLanguageId(uri) {
		if (uri.path.endsWith('.host')) {
			return 'host';
		}
	},
	createVirtualCode(_uri, languageId, snapshot) {
		if (languageId !== 'host') {
			return;
		}
		const text = snapshot.getText(0, snapshot.getLength());
		const embeddedCodes: VirtualCode[] = [];
		const blockRe = /---md\n([\s\S]*?)---/g;
		let match: RegExpExecArray | null;
		while ((match = blockRe.exec(text))) {
			const content = match[1];
			const offset = match.index + '---md\n'.length;
			embeddedCodes.push({
				id: 'md' + embeddedCodes.length,
				languageId: 'markdown',
				snapshot: {
					getText: (start, end) => content.slice(start, end),
					getLength: () => content.length,
					getChangeRange: () => undefined,
				},
				mappings: [{
					sourceOffsets: [offset],
					generatedOffsets: [0],
					lengths: [content.length],
					data: allFeatures,
				}],
			});
		}
		return {
			id: 'root',
			languageId: 'host',
			snapshot,
			mappings: [],
			embeddedCodes,
		};
	},
};

function setup(text: string) {
	const uri = URI.parse('file:///workspace/test.host');
	const language = createLanguage<URI>([hostPlugin], new Map(), id => {
		if (id.toString() === uri.toString()) {
			language.scripts.set(id, {
				getText: (start, end) => text.slice(start, end),
				getLength: () => text.length,
				getChangeRange: () => undefined,
			});
		}
	});
	const service = createLanguageService(language, [create()], { workspaceFolders: [] }, {});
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
