import { type LanguageServiceContext, SpanMapFeature, transformCompletionList } from '@volar/language-service';
import { getGeneratedPositions, getSourceRange } from '@volar/language-service/lib/utils/featureWorkers';
import type * as html from 'vscode-html-languageservice';
import { TextDocument } from 'vscode-html-languageservice';
import type { PugDocument } from '../pugDocument';

export function register(htmlLs: html.LanguageService) {
	const docForEmptyLineCompletion = TextDocument.create('file:///foo.html', 'html', 0, '< />');
	const htmlDocForEmptyLineCompletion = htmlLs.parseHTMLDocument(docForEmptyLineCompletion);
	const posForEmptyLine = docForEmptyLineCompletion.positionAt(1);

	return async (
		pugDoc: PugDocument,
		pos: html.Position,
		serviceContext: LanguageServiceContext,
		documentContext?: html.DocumentContext,
		options?: html.CompletionConfiguration,
	) => {
		const line = pugDoc.pugTextDocument.getText({
			start: { line: pos.line, character: 0 },
			end: { line: pos.line + 1, character: 0 },
		}).replace(/\r?\n$/, '');

		const htmlPositions = [...getGeneratedPositions(pugDoc.docs, pos, SpanMapFeature.All)];

		// the end of an empty line, where a tag starts unless the line is in the brackets of one
		if (
			line.trim() === '' && pos.character === line.length && !htmlPositions.some(htmlPos => isInTag(pugDoc, htmlPos))
		) {
			const htmlComplete = htmlLs.doComplete(
				docForEmptyLineCompletion,
				posForEmptyLine,
				htmlDocForEmptyLineCompletion,
				options,
			);
			for (const item of htmlComplete.items) {
				item.textEdit = undefined;
			}
			return htmlComplete;
		}

		for (const htmlPos of htmlPositions) {
			const htmlComplete = documentContext
				? await htmlLs.doComplete2(
					pugDoc.docs.document,
					htmlPos,
					pugDoc.htmlDocument,
					documentContext,
					options,
				)
				: htmlLs.doComplete(
					pugDoc.docs.document,
					htmlPos,
					pugDoc.htmlDocument,
					options,
				);

			return transformCompletionList(
				htmlComplete,
				htmlRange => getSourceRange(pugDoc.docs, htmlRange),
				pugDoc.docs.document,
				serviceContext,
			);
		}
	};
}

function isInTag({ docs, htmlDocument }: PugDocument, htmlPos: html.Position) {
	const offset = docs.document.offsetAt(htmlPos);
	const { start, startTagEnd, end } = htmlDocument.findNodeAt(offset);
	return offset > start && offset < (startTagEnd ?? end);
}
