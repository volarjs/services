import { type MappedDocument, SpanMap } from '@volar/language-service';
import { compile, piecesAsWritten } from 'muggle-pug';
import type * as html from 'vscode-html-languageservice';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { buildHTML } from './pugMappings';

export interface PugDocument extends ReturnType<ReturnType<typeof register>> {}

export function register(htmlLs: html.LanguageService) {
	return (pugCode: string) => {
		const compiled = compile(pugCode);
		// each range once, as a result is of what is written, not of each call of a mixin
		const { html, mappings } = buildHTML(pugCode, piecesAsWritten(compiled));
		const pugTextDocument = TextDocument.create('file:///file.pug', 'pug', 0, pugCode);
		const htmlTextDocument = TextDocument.create('foo.html', 'html', 0, html);
		const htmlDocument = htmlLs.parseHTMLDocument(htmlTextDocument);
		const docs: MappedDocument = {
			source: pugTextDocument,
			document: htmlTextDocument,
			map: new SpanMap(mappings),
		};

		return {
			ast: compiled.ast,
			error: compiled.error,
			pugTextDocument,
			htmlDocument,
			docs,
		};
	};
}
