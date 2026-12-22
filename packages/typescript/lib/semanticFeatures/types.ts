import type { LanguageServiceContext } from '@volar/language-service';
import type * as ts from 'typescript';
import type { TextDocument } from 'vscode-languageserver-textdocument';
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
	fileNameToUri: (fileName: string) => URI;
};
