import { SpanMapFeature, transformSelectionRanges } from '@volar/language-service';
import { getGeneratedPositions, getSourceRange } from '@volar/language-service/lib/utils/featureWorkers';
import type * as html from 'vscode-html-languageservice';
import type { PugDocument } from '../pugDocument';

export function register(htmlLs: html.LanguageService) {
	return (pugDoc: PugDocument, posArr: html.Position[]) => {
		const htmlPosArr = posArr
			.map(position => {
				for (const pos of getGeneratedPositions(pugDoc.docs, position, SpanMapFeature.All)) {
					return pos;
				}
			})
			.filter((v): v is NonNullable<typeof v> => !!v);

		const htmlResult = htmlLs.getSelectionRanges(
			pugDoc.docs[1],
			htmlPosArr,
		);

		return transformSelectionRanges(htmlResult, htmlRange => getSourceRange(pugDoc.docs, htmlRange));
	};
}
