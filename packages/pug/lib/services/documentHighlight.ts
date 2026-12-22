import { SpanMapFeature, transformLocations } from '@volar/language-service';
import { getGeneratedPositions, getSourceRange } from '@volar/language-service/lib/utils/featureWorkers';
import type * as html from 'vscode-html-languageservice';
import type { PugDocument } from '../pugDocument';

export function register(htmlLs: html.LanguageService) {
	return (pugDoc: PugDocument, pos: html.Position) => {
		for (const htmlPos of getGeneratedPositions(pugDoc.docs, pos, SpanMapFeature.All)) {
			const htmlResult = htmlLs.findDocumentHighlights(
				pugDoc.docs.document,
				htmlPos,
				pugDoc.htmlDocument,
			);

			return transformLocations(
				htmlResult,
				htmlRange => getSourceRange(pugDoc.docs, htmlRange),
			);
		}
	};
}
