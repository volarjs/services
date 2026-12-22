import { SpanMapFeature, transformSelectionRange } from '@volar/language-service';
import { getGeneratedPositions, getSourceRange } from '@volar/language-service/lib/utils/featureWorkers';
import type * as html from 'vscode-html-languageservice';
import type { PugDocument } from '../pugDocument';

export function register(htmlLs: html.LanguageService) {
	return (pugDoc: PugDocument, posArr: html.Position[]): html.SelectionRange[] => {
		const htmlPosArr = posArr.map(position => {
			for (const pos of getGeneratedPositions(pugDoc.docs, position, SpanMapFeature.All)) {
				return pos;
			}
		});
		const htmlResult = htmlLs.getSelectionRanges(
			pugDoc.docs.document,
			htmlPosArr.filter(position => !!position),
		);

		// an editor assigns the ranges to its cursors by their index
		let next = 0;
		return posArr.map((position, i) => {
			const selectionRange = htmlPosArr[i] && transformSelectionRange(
				htmlResult[next++],
				htmlRange => getSourceRange(pugDoc.docs, htmlRange),
			);
			return selectionRange ?? { range: { start: position, end: position } };
		});
	};
}
