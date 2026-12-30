import type { LanguageServiceContext } from '@volar/language-service';
import type * as ts from 'typescript';
import type { Position, TextDocument } from 'vscode-languageserver-textdocument';
import type { URI } from 'vscode-uri';

export type SharedContext = LanguageServiceContext & {
	languageServiceHost: ts.LanguageServiceHost;
	languageService: ts.LanguageService;
	getTextDocument: (uri: URI) => TextDocument | undefined;
	uriToFileName: (uri: URI) => string;
	/**
	 * The file that TypeScript has for `document`, to ask it about at once, not after an `await`. Throws if the file was edited since
	 * `document`: TypeScript answers for the text it has now, and an offset in one text is no place in the other.
	 */
	getFileName: (document: TextDocument) => string;
	/**
	 * What to ask TypeScript with about the word at `position`, the text before it, or all of `document`, if the answer changes
	 * nothing. It is answered for `document` also if the file was edited since: the `document` and the `getTextDocument` that are
	 * returned take and give the offsets of TypeScript, for the places that `document` has. Throws if the edit replaced that text.
	 */
	getQuestion: (document: TextDocument, position?: Position, ofTextBefore?: boolean) => SharedContext & {
		fileName: string;
		document: TextDocument;
		offset: number;
	};
	fileNameToUri: (fileName: string) => URI;
};
