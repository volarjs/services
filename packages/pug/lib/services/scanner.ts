import { getSourcePosition } from '@volar/language-service/lib/utils/featureWorkers';
import type * as html from 'vscode-html-languageservice';
import type { PugDocument } from '../pugDocument';

export function register(htmlLs: html.LanguageService) {
	return (pugDoc: PugDocument, initialOffset = 0) => {
		const { source: pugTextDocument, document: htmlTextDocument, map } = pugDoc.docs;
		const htmlOffset = map.segments.find(segment => segment.originalStart >= initialOffset)?.virtualStart;

		if (htmlOffset === undefined) {
			return;
		}

		const htmlScanner = htmlLs.createScanner(htmlTextDocument.getText(), htmlOffset);

		// @ts-expect-error
		const scanner: html.Scanner = {
			scan: () => {
				return htmlScanner.scan();
			},
			getTokenOffset: () => {
				return toSourceOffset(htmlScanner.getTokenOffset());
			},
			getTokenEnd: () => {
				return toSourceOffset(htmlScanner.getTokenEnd());
			},
			getTokenText: htmlScanner.getTokenText,
			getTokenLength: htmlScanner.getTokenLength,
			getTokenError: htmlScanner.getTokenError,
			getScannerState: htmlScanner.getScannerState,
		};

		return scanner;

		function toSourceOffset(htmlTokenOffset: number) {
			const position = getSourcePosition(pugDoc.docs, htmlTextDocument.positionAt(htmlTokenOffset));
			return position ? pugTextDocument.offsetAt(position) : -1;
		}
	};
}
