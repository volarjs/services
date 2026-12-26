import type {
	Disposable,
	DocumentSelector,
	FormattingOptions,
	LanguageServiceContext,
	LanguageServicePlugin,
	LanguageServicePluginInstance,
	ProviderResult,
} from '@volar/language-service';
import * as html from 'vscode-html-languageservice';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI, Utils } from 'vscode-uri';

export interface Provide {
	'html/htmlDocument': (document: TextDocument) => html.HTMLDocument | undefined;
	'html/languageService': () => html.LanguageService;
	'html/documentContext': () => html.DocumentContext;
}

export function resolveReference(ref: string, baseUri: URI, workspaceFolders: URI[]) {
	if (ref.match(/^\w[\w\d+.-]*:/)) {
		// starts with a schema
		return ref;
	}
	if (ref[0] === '/') { // resolve absolute path against the current workspace folder
		const folderUri = getRootFolder();
		if (folderUri) {
			return folderUri + ref.substr(1);
		}
	}
	const baseUriDir = baseUri.path.endsWith('/') ? baseUri : Utils.dirname(baseUri);
	return Utils.resolvePath(baseUriDir, ref).toString(true);

	function getRootFolder(): string | undefined {
		for (const folder of workspaceFolders) {
			let folderURI = folder.toString();
			if (!folderURI.endsWith('/')) {
				folderURI = folderURI + '/';
			}
			if (baseUri.toString().startsWith(folderURI)) {
				return folderURI;
			}
		}
	}
}

/**
 * The data of the files that the setting `html.customData` names: with a path relative to a workspace folder, or with a URI, as
 * the client gives it for a file of an extension. A `getCustomData` that has data of its own adds it to this.
 */
export async function readCustomData(context: LanguageServiceContext) {
	const setting: unknown = await context.env.getConfiguration?.('html.customData');
	// Some clients answer with `[null]` when there is no setting.
	const files = Array.isArray(setting) ? setting.filter(file => typeof file === 'string') : [];
	const customData: html.IHTMLDataProvider[] = [];
	for (const file of files) {
		const uris = /^\w[\w\d+.-]*:/.test(file)
			? [URI.parse(file)]
			: context.env.workspaceFolders.map(folder => Utils.resolvePath(folder, file));
		for (const uri of uris) {
			const json = await context.env.fs?.readFile(uri);
			if (json) {
				try {
					customData.push(html.newHTMLDataProvider(file, JSON.parse(json)));
				}
				catch (error) {
					console.error(error);
				}
				break;
			}
		}
	}
	return customData;
}

export function create({
	documentSelector = ['html'],
	configurationSections = {
		autoCreateQuotes: 'html.autoCreateQuotes',
		autoClosingTags: 'html.autoClosingTags',
	},
	useDefaultDataProvider = true,
	getDocumentContext = context => {
		return {
			resolveReference(ref, base) {
				let baseUri = URI.parse(base);
				const decoded = context.decodeEmbeddedDocumentUri(baseUri);
				if (decoded) {
					baseUri = decoded[0];
				}
				return resolveReference(ref, baseUri, context.env.workspaceFolders);
			},
		};
	},
	isFormattingEnabled = async (_document, context) => {
		return await context.env.getConfiguration?.('html.format.enable') ?? true;
	},
	getFormattingOptions = async (_document, options, context) => {
		const formatSettings: html.FormattingOptions = {
			...options,
			endWithNewline: options.insertFinalNewline ? true : options.trimFinalNewlines ? false : undefined,
			...await context.env.getConfiguration?.('html.format'),
		};
		// https://github.com/microsoft/vscode/blob/a8f73340be02966c3816a2f23cb7e446a3a7cb9b/extensions/html-language-features/server/src/modes/htmlMode.ts#L47-L51
		// Without a setting the formatter keeps `pre` and `textarea`. A list takes the place of these, so they are in it here.
		const contentUnformatted = formatSettings.contentUnformatted ?? 'pre,textarea';
		formatSettings.contentUnformatted = contentUnformatted ? contentUnformatted + ',script' : 'script';
		return formatSettings;
	},
	getCompletionConfiguration = async (_document, context) => {
		return await context.env.getConfiguration?.('html.completion');
	},
	getHoverSettings = async (_document, context) => {
		return await context.env.getConfiguration?.('html.hover');
	},
	getCustomData = readCustomData,
	onDidChangeCustomData = (listener, context) => {
		const disposable = context.env.onDidChangeConfiguration?.(listener);
		return {
			dispose() {
				disposable?.dispose();
			},
		};
	},
}: {
	documentSelector?: DocumentSelector;
	configurationSections?: {
		autoCreateQuotes: string;
		autoClosingTags: string;
	};
	useDefaultDataProvider?: boolean;
	isFormattingEnabled?(document: TextDocument, context: LanguageServiceContext): ProviderResult<boolean>;
	getDocumentContext?(context: LanguageServiceContext): html.DocumentContext;
	getFormattingOptions?(
		document: TextDocument,
		options: FormattingOptions,
		context: LanguageServiceContext,
	): ProviderResult<html.HTMLFormatConfiguration>;
	getCompletionConfiguration?(
		document: TextDocument,
		context: LanguageServiceContext,
	): ProviderResult<html.CompletionConfiguration | undefined>;
	getHoverSettings?(
		document: TextDocument,
		context: LanguageServiceContext,
	): ProviderResult<html.HoverSettings | undefined>;
	getCustomData?(context: LanguageServiceContext): ProviderResult<html.IHTMLDataProvider[]>;
	onDidChangeCustomData?(listener: () => void, context: LanguageServiceContext): Disposable;
} = {}): LanguageServicePlugin {
	return {
		name: 'html',
		capabilities: {
			completionProvider: {
				// https://github.com/microsoft/vscode/blob/09850876e652688fb142e2e19fd00fd38c0bc4ba/extensions/html-language-features/server/src/htmlServer.ts#L183
				triggerCharacters: ['.', ':', '<', '"', '=', '/'],
			},
			renameProvider: {
				prepareProvider: true,
			},
			hoverProvider: true,
			documentHighlightProvider: true,
			documentLinkProvider: {},
			documentSymbolProvider: true,
			foldingRangeProvider: true,
			selectionRangeProvider: true,
			documentFormattingProvider: true,
			linkedEditingRangeProvider: true,
			autoInsertionProvider: {
				triggerCharacters: ['=', '>', '/'],
				configurationSections: [
					configurationSections.autoCreateQuotes,
					configurationSections.autoClosingTags,
					configurationSections.autoClosingTags,
				],
			},
		},
		create(context): LanguageServicePluginInstance<Provide> {
			const htmlDocuments = new WeakMap<TextDocument, [number, html.HTMLDocument]>();
			const fileSystemProvider: html.FileSystemProvider = {
				stat: async uri =>
					await context.env.fs?.stat(URI.parse(uri))
						?? { type: html.FileType.Unknown, ctime: 0, mtime: 0, size: -1 },
				readDirectory: async uri => await context.env.fs?.readDirectory(URI.parse(uri)) ?? [],
			};
			const documentContext = getDocumentContext(context);
			const htmlLs = html.getLanguageService({
				fileSystemProvider,
				clientCapabilities: context.env.clientCapabilities,
				useDefaultDataProvider,
			});
			const disposable = onDidChangeCustomData(() => initializing = undefined, context);

			let initializing: Promise<void> | undefined;

			return {
				dispose() {
					disposable.dispose();
				},

				provide: {
					'html/htmlDocument': document => {
						if (matchDocument(documentSelector, document)) {
							return getHtmlDocument(document);
						}
					},
					'html/languageService': () => htmlLs,
					'html/documentContext': () => documentContext,
				},

				async provideCompletionItems(document, position) {
					return worker(document, async htmlDocument => {
						const configs = await getCompletionConfiguration(document, context);
						return htmlLs.doComplete2(document, position, htmlDocument, documentContext, configs);
					});
				},

				provideRenameRange(document, position) {
					return worker(document, htmlDocument => {
						const offset = document.offsetAt(position);
						return htmlLs
							.findDocumentHighlights(document, position, htmlDocument)
							?.find(h => offset >= document.offsetAt(h.range.start) && offset <= document.offsetAt(h.range.end))
							?.range;
					});
				},

				provideRenameEdits(document, position, newName) {
					return worker(document, htmlDocument => {
						return htmlLs.doRename(document, position, newName, htmlDocument);
					});
				},

				async provideHover(document, position) {
					return worker(document, async htmlDocument => {
						const hoverSettings = await getHoverSettings(document, context);
						return htmlLs.doHover(document, position, htmlDocument, hoverSettings);
					});
				},

				provideDocumentHighlights(document, position) {
					return worker(document, htmlDocument => {
						return htmlLs.findDocumentHighlights(document, position, htmlDocument);
					});
				},

				provideDocumentLinks(document) {
					return worker(document, () => {
						return htmlLs.findDocumentLinks(document, documentContext);
					});
				},

				provideDocumentSymbols(document) {
					return worker(document, htmlDocument => {
						return htmlLs.findDocumentSymbols2(document, htmlDocument);
					});
				},

				provideFoldingRanges(document) {
					return worker(document, () => {
						return htmlLs.getFoldingRanges(document, context.env.clientCapabilities?.textDocument?.foldingRange);
					});
				},

				provideSelectionRanges(document, positions) {
					return worker(document, () => {
						return htmlLs.getSelectionRanges(document, positions);
					});
				},

				async provideDocumentFormattingEdits(document, formatRange, options, codeOptions) {
					return worker(document, async () => {
						if (!await isFormattingEnabled(document, context)) {
							return;
						}

						// https://github.com/microsoft/vscode/blob/dce493cb6e36346ef2714e82c42ce14fc461b15c/extensions/html-language-features/server/src/modes/formatting.ts#L13-L23
						const endPos = formatRange.end;
						let endOffset = document.offsetAt(endPos);
						const content = document.getText();
						if (endPos.character === 0 && endPos.line > 0 && endOffset !== content.length) {
							// if selection ends after a new line, exclude that new line
							const prevLineStart = document.offsetAt({ line: endPos.line - 1, character: 0 });
							while (isEOL(content, endOffset - 1) && endOffset > prevLineStart) {
								endOffset--;
							}
							formatRange = {
								start: formatRange.start,
								end: document.positionAt(endOffset),
							};
						}

						const formatSettings = await getFormattingOptions(document, options, context);

						let formatDocument = document;
						let prefixes = [];
						let suffixes = [];

						if (codeOptions?.initialIndentLevel) {
							for (let i = 0; i < codeOptions.initialIndentLevel; i++) {
								if (i === codeOptions.initialIndentLevel - 1) {
									prefixes.push('<template>');
									suffixes.unshift('</template>');
								}
								else {
									prefixes.push('<template>\n');
									suffixes.unshift('\n</template>');
								}
							}
							formatDocument = TextDocument.create(
								document.uri,
								document.languageId,
								document.version,
								prefixes.join('') + document.getText() + suffixes.join(''),
							);
							formatRange = {
								start: formatDocument.positionAt(0),
								end: formatDocument.positionAt(formatDocument.getText().length),
							};
						}

						let edits = htmlLs.format(formatDocument, formatRange, formatSettings);

						if (codeOptions) {
							let newText = TextDocument.applyEdits(formatDocument, edits);
							for (const prefix of prefixes) {
								newText = newText.trimStart().slice(prefix.trim().length);
							}
							for (const suffix of suffixes.reverse()) {
								newText = newText.trimEnd().slice(0, -suffix.trim().length);
							}
							if (!codeOptions.initialIndentLevel && codeOptions.level > 0) {
								newText = ensureNewLines(newText);
							}
							edits = [{
								range: {
									start: document.positionAt(0),
									end: document.positionAt(document.getText().length),
								},
								newText,
							}];
						}

						return edits;

						function ensureNewLines(newText: string) {
							const verifyDocument = TextDocument.create(
								document.uri,
								document.languageId,
								document.version,
								'<template>' + newText + '</template>',
							);
							const verifyEdits = htmlLs.format(verifyDocument, undefined, formatSettings);
							let verifyText = TextDocument.applyEdits(verifyDocument, verifyEdits);
							verifyText = verifyText.trim().slice('<template>'.length, -'</template>'.length);
							if (startWithNewLine(verifyText) !== startWithNewLine(newText)) {
								if (startWithNewLine(verifyText)) {
									newText = '\n' + newText;
								}
								else if (newText.startsWith('\n')) {
									newText = newText.slice(1);
								}
								else if (newText.startsWith('\r\n')) {
									newText = newText.slice(2);
								}
							}
							if (endWithNewLine(verifyText) !== endWithNewLine(newText)) {
								if (endWithNewLine(verifyText)) {
									newText = newText + '\n';
								}
								else if (newText.endsWith('\n')) {
									newText = newText.slice(0, -1);
								}
								else if (newText.endsWith('\r\n')) {
									newText = newText.slice(0, -2);
								}
							}
							return newText;
						}

						function startWithNewLine(text: string) {
							return text.startsWith('\n') || text.startsWith('\r\n');
						}

						function endWithNewLine(text: string) {
							return text.endsWith('\n') || text.endsWith('\r\n');
						}
					});
				},

				provideLinkedEditingRanges(document, position) {
					return worker(document, htmlDocument => {
						const ranges = htmlLs.findLinkedEditingRanges(document, position, htmlDocument);

						if (!ranges) {
							return;
						}

						return { ranges };
					});
				},

				async provideAutoInsertSnippet(document, selection, lastChange) {
					// selection must at end of change
					if (document.offsetAt(selection) !== lastChange.rangeOffset + lastChange.text.length) {
						return;
					}
					return worker(document, async htmlDocument => {
						if (lastChange.rangeLength === 0 && !/\n/.test(lastChange.text)) {
							if (lastChange.text.endsWith('=')) {
								const enabled = await context.env.getConfiguration?.(configurationSections.autoCreateQuotes) ?? true;
								if (enabled) {
									const completionConfiguration = await getCompletionConfiguration(document, context);
									const text = htmlLs.doQuoteComplete(document, selection, htmlDocument, completionConfiguration);
									return text ?? undefined;
								}
							}
							if (lastChange.text.endsWith('>') || lastChange.text.endsWith('/')) {
								const enabled = await context.env.getConfiguration?.(configurationSections.autoClosingTags) ?? true;
								if (enabled) {
									const text = htmlLs.doTagComplete(document, selection, htmlDocument);
									return text ?? undefined;
								}
							}
						}
					});
				},
			};

			function getHtmlDocument(document: TextDocument) {
				const cache = htmlDocuments.get(document);
				if (cache) {
					const [cacheVersion, cacheDoc] = cache;
					if (cacheVersion === document.version) {
						return cacheDoc;
					}
				}

				const doc = htmlLs.parseHTMLDocument(document);
				htmlDocuments.set(document, [document.version, doc]);

				return doc;
			}

			async function worker<T>(document: TextDocument, callback: (htmlDocument: html.HTMLDocument) => T) {
				if (!matchDocument(documentSelector, document)) {
					return;
				}

				const htmlDocument = getHtmlDocument(document);
				if (!htmlDocument) {
					return;
				}

				await (initializing ??= initialize());

				return callback(htmlDocument);
			}

			async function initialize() {
				const customData = await getCustomData(context);
				htmlLs.setDataProviders(useDefaultDataProvider, customData);
			}
		},
	};
}

function isEOL(content: string, offset: number) {
	return isNewlineCharacter(content.charCodeAt(offset));
}

const CR = '\r'.charCodeAt(0);
const NL = '\n'.charCodeAt(0);
function isNewlineCharacter(charCode: number) {
	return charCode === CR || charCode === NL;
}

function matchDocument(selector: DocumentSelector, document: TextDocument) {
	for (const sel of selector) {
		if (sel === document.languageId || (typeof sel === 'object' && sel.language === document.languageId)) {
			return true;
		}
	}
	return false;
}
