import type { SelectionRange } from '@volar/language-service';
import { expect, test } from 'vitest';
import * as html from 'vscode-html-languageservice';
import { getLanguageService } from '../lib/languageService';

const pugLs = getLanguageService(html.getLanguageService());

function selections(pugCode: string, text: string) {
	const pugDoc = pugLs.parsePugDocument(pugCode);
	const position = pugDoc.pugTextDocument.positionAt(pugCode.indexOf(text) + 1);
	const texts: string[] = [];
	for (
		let selection: SelectionRange | undefined = pugLs.getSelectionRanges(pugDoc, [position])[0];
		selection;
		selection = selection.parent
	) {
		texts.push(pugDoc.pugTextDocument.getText(selection.range).trim());
	}
	return texts;
}

test('every selection range is one of the pug code', () => {
	const pugCode = 'div\n  ul\n    li(title="t") a\n  p b';
	expect(selections(pugCode, 'title')).toEqual([
		'title',
		'title="t"',
		'li(title="t")',
		'li(title="t") a',
		'ul\n    li(title="t") a',
		'ul\n    li(title="t") a\n  p b',
		pugCode,
	]);
});

test('every cursor has its own ranges, and an empty one where the pug code has no HTML', () => {
	const pugDoc = pugLs.parsePugDocument('ul\n  if shown\n    li a');
	const { pugTextDocument } = pugDoc;
	const positions = ['ul', 'shown', 'li'].map(text =>
		pugTextDocument.positionAt(pugTextDocument.getText().indexOf(text) + 1)
	);
	const selections = pugLs.getSelectionRanges(pugDoc, positions);
	expect(selections.map(({ range }) => pugTextDocument.getText(range))).toEqual(['ul', '', 'li']);
	expect(selections[1]).toEqual({ range: { start: positions[1], end: positions[1] } });
});
