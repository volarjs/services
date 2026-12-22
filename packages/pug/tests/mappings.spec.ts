import { SpanMapFidelity, SpanMapKind } from '@volar/language-service';
import { expect, test } from 'vitest';
import * as html from 'vscode-html-languageservice';
import { getLanguageService } from '../lib/languageService';

const pugLs = getLanguageService(html.getLanguageService());
const pugCode = `//- hidden
// shown
div#app.row(title="t", hidden)
  | text
  p.
    block text
`;

test('only HTML that is written in the pug code is mapped as verbatim', () => {
	const { document: htmlDocument, map } = pugLs.parsePugDocument(pugCode).docs;
	const texts = (kind: SpanMapKind) =>
		map.segments
			.filter(segment => segment.kind === kind)
			.map(segment => [
				htmlDocument.getText().slice(segment.virtualStart, segment.virtualEnd),
				pugCode.slice(segment.originalStart, segment.originalEnd),
			]);
	for (const [htmlText, pugText] of texts(SpanMapKind.Verbatim)) {
		expect(htmlText).toBe(pugText);
	}
	expect(texts(SpanMapKind.Atom)).toContainEqual(['class', '.']);
});

test('a place inside of the `class` of a class literal is its `.`, and not an exact place behind it', () => {
	const code = 'p.row';
	const { document: htmlDocument, map } = pugLs.parsePugDocument(code).docs;
	const start = htmlDocument.getText().indexOf('class');
	expect(map.virtualToOriginalSpan({ pos: start + 2, end: start + 4 })).toEqual({
		range: { pos: 1, end: 2 },
		fidelity: SpanMapFidelity.Atom,
	});
});
