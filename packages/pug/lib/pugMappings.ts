import { SpanMapKind, type SpanMapSegment } from '@volar/language-service';
import type { CompileResult } from 'muggle-pug' with { 'resolution-mode': 'import' };

/** The HTML of `pieces`, and the mappings from it to `pugCode`. */
export function buildHTML(pugCode: string, pieces: CompileResult['pieces']) {
	let html = '';
	const mappings: SpanMapSegment[] = [];
	for (const [i, piece] of pieces.entries()) {
		if (typeof piece === 'string') {
			html += piece;
			continue;
		}
		const { start, end } = piece;
		// The empty range at the end of an element is a place only where no range follows it: what starts there is not at the
		// end of the element before it, but at its own start.
		if (start === end && piece.text === undefined && typeof pieces[i + 1] === 'object') {
			continue;
		}
		const pugText = pugCode.slice(start, end);
		const text = piece.text ?? pugText;
		mappings.push({
			virtualStart: html.length,
			virtualEnd: html.length + text.length,
			originalStart: start,
			originalEnd: end,
			// `class` stands for the `.` of a class literal, and `<` for no text at all
			kind: text === pugText ? SpanMapKind.Verbatim : SpanMapKind.Atom,
		});
		html += text;
	}
	return { html, mappings };
}
