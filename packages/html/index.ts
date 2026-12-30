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

/** A selection of lines ends at the start of the next one, which is not in it. */
function excludeLastLineBreak(document: TextDocument, { start, end }: html.Range): html.Range {
	const { length } = document.getText();
	const endOffset = document.offsetAt(end);
	return end.character || !end.line || endOffset === length
		? { start, end }
		: { start, end: document.positionAt(endOffset - 1) };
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

						const formatSettings = await getFormattingOptions(document, options, context);
						if (!codeOptions) {
							return htmlLs.format(document, excludeLastLineBreak(document, formatRange), formatSettings);
						}

						const text = document.getText();
						const format = (text: string) => {
							const formatDocument = TextDocument.create(document.uri, document.languageId, document.version, text);
							return TextDocument.applyEdits(formatDocument, htmlLs.format(formatDocument, undefined, formatSettings));
						};
						// The formatter has no option for the level that the code starts at: it is given in as many elements.
						const { level, initialIndentLevel } = codeOptions;
						let newText = format(
							'<template>'.repeat(initialIndentLevel) + text + '</template>'.repeat(initialIndentLevel),
						);
						for (let i = 0; i < initialIndentLevel; i++) {
							newText = newText.trim().slice('<template>'.length, -'</template>'.length);
						}
						if (!initialIndentLevel && level) {
							// whether the code starts and ends on lines of its own is known in an element only
							const [, start, end] = /^<template>(\n?)[^]*?(\n?)<\/template>\s*$/.exec(
								format(`<template>${text}</template>`),
							)!;
							newText = start + newText.trim() + end;
						}
						return [{
							range: { start: document.positionAt(0), end: document.positionAt(text.length) },
							newText,
						}];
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

function matchDocument(selector: DocumentSelector, document: TextDocument) {
	for (const sel of selector) {
		if (sel === document.languageId || (typeof sel === 'object' && sel.language === document.languageId)) {
			return true;
		}
	}
	return false;
}
