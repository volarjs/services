import { SpanMapKind, type SpanMapSegment } from '@volar/language-service';
import type { CompileResult } from 'muggle-pug' with { 'resolution-mode': 'import' };

/** The HTML of `pieces`, and the mappings from it to `pugCode`. */
export function buildHTML(pugCode: string, pieces: CompileResult['pieces']) {
	let html = '';
	const mappings: SpanMapSegment[] = [];
	for (const piece of pieces) {
		if (typeof piece === 'string') {
			html += piece;
			continue;
		}
		const { start, end } = piece;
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
