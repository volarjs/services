import type { LanguageServiceContext } from '@volar/language-service';
import { expect, test } from 'vitest';
import * as html from 'vscode-html-languageservice';
import { getLanguageService } from '../lib/languageService';

const pugLs = getLanguageService(html.getLanguageService());

/** What is completed at the `|` of `pugCode`. */
async function complete(pugCode: string) {
	const document = pugLs.parsePugDocument(pugCode.replace('|', ''));
	const position = document.pugTextDocument.positionAt(pugCode.indexOf('|'));
	const labels = (await pugLs.doComplete(document, position, {} as LanguageServiceContext))?.items.map(item =>
		item.label
	);
	return labels?.includes('div') ? 'tags' : labels?.includes('lang') ? 'attributes' : 'nothing';
}

test.each([
	'p(|)',
	'p( |)',
	'p(| title="a")',
	'p.row(|)',
	'p(|)/',
	'p(|)&attributes(all)',
	'p(|) text',
	'div: p(|)',
	'p(\n  |\n)',
	'p(\n  title="a"\n  |\n  id="b"\n)',
	'p(\n  title="a > b"\n  |\n)',
	'div\n  p(\n    |\n  )\n  p',
	'p(\n  |\n) text',
])('attributes are completed in the brackets of a tag: %j', async pugCode => {
	expect(await complete(pugCode)).toBe('attributes');
});

test.each([
	'|',
	'p(title)\n|',
	'p(title)\n|\np',
	'div\n  p()\n  |\n  p',
	'div\n  p(\n    title\n  )\n  |',
	'div\n  p\n    b\n    |\n  p',
])('tags are completed in an empty line outside of brackets: %j', async pugCode => {
	expect(await complete(pugCode)).toBe('tags');
});
