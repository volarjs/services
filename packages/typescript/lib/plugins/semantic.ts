import type {
	CancellationToken,
	CodeActionKind,
	CompletionItemKind,
	DocumentHighlight,
	FileChangeType,
	FormattingOptions,
	InsertTextFormat,
	LanguageServiceContext,
	LanguageServicePlugin,
	LanguageServicePluginInstance,
	Location,
	ParameterInformation,
	ProviderResult,
	SignatureHelpTriggerKind,
	SignatureInformation,
	VirtualCode,
	WorkspaceEdit,
} from '@volar/language-service';
import * as path from 'path-browserify';
import * as semver from 'semver';
import type * as ts from 'typescript';
import * as tsWithImportCache from 'typescript-auto-import-cache';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { getFormatCodeSettings } from '../configs/getFormatCodeSettings';
import { getUserPreferences } from '../configs/getUserPreferences';
import * as codeActions from '../semanticFeatures/codeAction';
import * as codeActionResolve from '../semanticFeatures/codeActionResolve';
import * as semanticTokens from '../semanticFeatures/semanticTokens';
import type { SharedContext } from '../semanticFeatures/types';
import {
	ContentModifiedError,
	EarlierDocument,
	getConfigTitle,
	isJsonDocument,
	isTsDocument,
	safeCall,
} from '../shared';
import {
	applyCompletionEntryDetails,
	convertCallHierarchyIncomingCall,
	convertCallHierarchyItem,
	convertCallHierarchyOutgoingCall,
	convertCompletionInfo,
	convertDefinitionInfoAndBoundSpan,
	convertDiagnostic,
	convertDocumentSpanToLocation,
	convertDocumentSpantoLocationLink,
	convertFileTextChanges,
	convertHighlightSpan,
	convertInlayHint,
	convertNavigateToItem,
	convertQuickInfo,
	convertRenameLocations,
	convertTextSpan,
	getLineText,
} from '../utils/lspConverters';
import { snippetForFunctionCall } from '../utils/snippetForFunctionCall';

export interface Provide {
	'typescript/languageService': () => ts.LanguageService;
	'typescript/languageServiceHost': () => ts.LanguageServiceHost;
	'typescript/documentFileName': (uri: URI) => string;
	'typescript/documentUri': (fileName: string) => URI;
}

export interface CompletionItemData {
	uri: string;
	fileName: string;
	offset: number;
	originalItem: {
		name: ts.CompletionEntry['name'];
		source: ts.CompletionEntry['source'];
		data: ts.CompletionEntry['data'];
		labelDetails: ts.CompletionEntry['labelDetails'];
	};
}

const documentRegistries: [boolean, string, ts.DocumentRegistry][] = [];

function getDocumentRegistry(
	ts: typeof import('typescript'),
	useCaseSensitiveFileNames: boolean,
	currentDirectory: string,
) {
	let documentRegistry = documentRegistries.find(item =>
		item[0] === useCaseSensitiveFileNames && item[1] === currentDirectory
	)?.[2];
	if (!documentRegistry) {
		documentRegistry = ts.createDocumentRegistry(useCaseSensitiveFileNames, currentDirectory);
		documentRegistries.push([useCaseSensitiveFileNames, currentDirectory, documentRegistry]);
	}
	return documentRegistry;
}

export function create(
	ts: typeof import('typescript'),
	{
		disableAutoImportCache = false,
		isValidationEnabled = async (document, context) => {
			return await context.env.getConfiguration<boolean>?.(getConfigTitle(document) + '.validate.enable') ?? true;
		},
		isSuggestionsEnabled = async (document, context) => {
			return await context.env.getConfiguration<boolean>?.(getConfigTitle(document) + '.suggest.enabled') ?? true;
		},
	}: {
		disableAutoImportCache?: boolean;
		isValidationEnabled?(document: TextDocument, context: LanguageServiceContext): ProviderResult<boolean>;
		isSuggestionsEnabled?(document: TextDocument, context: LanguageServiceContext): ProviderResult<boolean>;
	} = {},
): LanguageServicePlugin {
	return {
		name: 'typescript-semantic',
		capabilities: {
			completionProvider: {
				triggerCharacters: getBasicTriggerCharacters(ts.version),
				resolveProvider: true,
			},
			renameProvider: {
				prepareProvider: true,
			},
			fileRenameEditsProvider: true,
			codeActionProvider: {
				codeActionKinds: [
					'' satisfies typeof CodeActionKind.Empty,
					'quickfix' satisfies typeof CodeActionKind.QuickFix,
					'refactor' satisfies typeof CodeActionKind.Refactor,
					'refactor.extract' satisfies typeof CodeActionKind.RefactorExtract,
					'refactor.inline' satisfies typeof CodeActionKind.RefactorInline,
					'refactor.rewrite' satisfies typeof CodeActionKind.RefactorRewrite,
					'source' satisfies typeof CodeActionKind.Source,
					'source.fixAll' satisfies typeof CodeActionKind.SourceFixAll,
					'source.organizeImports' satisfies typeof CodeActionKind.SourceOrganizeImports,
				],
				resolveProvider: true,
			},
			inlayHintProvider: {},
			callHierarchyProvider: true,
			definitionProvider: true,
			typeDefinitionProvider: true,
			diagnosticProvider: {
				interFileDependencies: true,
				workspaceDiagnostics: false,
			},
			hoverProvider: true,
			implementationProvider: true,
			referencesProvider: true,
			fileReferencesProvider: true,
			documentHighlightProvider: true,
			semanticTokensProvider: {
				// https://code.visualstudio.com/api/language-extensions/semantic-highlight-guide#standard-token-types-and-modifiers
				legend: {
					tokenTypes: [
						'namespace',
						'class',
						'enum',
						'interface',
						'typeParameter',
						'type',
						'parameter',
						'variable',
						'property',
						'enumMember',
						'function',
						'method',
					],
					tokenModifiers: [
						'declaration',
						'readonly',
						'static',
						'async',
						'defaultLibrary',
						'local', // additional
					],
				},
			},
			workspaceSymbolProvider: {},
			signatureHelpProvider: {
				triggerCharacters: ['(', ',', '<'],
				retriggerCharacters: [')'],
			},
		},
		create(context): LanguageServicePluginInstance<Provide> {
			if (!context.project.typescript) {
				console.warn(`[volar] typescript-semantic requires typescript project.`);
				return {};
			}
			const { sys, languageServiceHost, uriConverter, getExtraServiceScript } = context.project.typescript;
			let languageService: ts.LanguageService;
			let created: ReturnType<typeof tsWithImportCache.createLanguageService> | undefined;
			if (disableAutoImportCache) {
				languageService = ts.createLanguageService(
					languageServiceHost,
					getDocumentRegistry(ts, sys.useCaseSensitiveFileNames, languageServiceHost.getCurrentDirectory()),
				);
			}
			else {
				created = tsWithImportCache.createLanguageService(
					ts,
					sys,
					languageServiceHost,
					proxiedHost =>
						ts.createLanguageService(
							proxiedHost,
							getDocumentRegistry(ts, sys.useCaseSensitiveFileNames, languageServiceHost.getCurrentDirectory()),
						),
				);
				languageService = created.languageService;
			}
			const ctx: SharedContext = {
				...context,
				languageServiceHost,
				languageService,
				uriToFileName(uri) {
					const virtualScript = getVirtualScriptByUri(uri);
					if (virtualScript) {
						return virtualScript.fileName;
					}
					return uriConverter.asFileName(uri);
				},
				getFileName(document) {
					const uri = URI.parse(document.uri);
					const current = ctx.getTextDocument(uri);
					// an edit elsewhere in the file leaves the text of an embedded document as it was
					if (current !== document && current?.getText() !== document.getText()) {
						throw new ContentModifiedError(document);
					}
					return ctx.uriToFileName(uri);
				},
				getQuestion(document, position = { line: 0, character: 0 }, ofTextBefore = false) {
					const uri = URI.parse(document.uri);
					const fileName = ctx.uriToFileName(uri);
					const current = ctx.getTextDocument(uri);
					if (current === document || current?.getText() === document.getText()) {
						return { ...ctx, fileName, document, offset: document.offsetAt(position) };
					}
					const earlier = current && new EarlierDocument(document, current.getText());
					const offset = earlier?.findOffset(position, ofTextBefore);
					if (!earlier || offset === undefined) {
						throw new ContentModifiedError(document);
					}
					return {
						...ctx,
						fileName,
						document: earlier,
						offset,
						getTextDocument: asked => asked.toString() === uri.toString() ? earlier : ctx.getTextDocument(asked),
					};
				},
				fileNameToUri(fileName) {
					const extraServiceScript = getExtraServiceScript(fileName);
					if (extraServiceScript) {
						const sourceUri = uriConverter.asUri(extraServiceScript.sourceScript.fileName);
						return context.encodeEmbeddedDocumentUri(sourceUri, extraServiceScript.code.id);
					}

					const uri = uriConverter.asUri(fileName);
					const sourceScript = context.getScript(uri);
					const serviceScript = sourceScript?.generated?.languagePlugin.typescript?.getServiceScript(
						sourceScript.generated.root,
					);
					if (sourceScript && serviceScript) {
						return context.encodeEmbeddedDocumentUri(sourceScript.id, serviceScript.code.id);
					}

					return uri;
				},
				getTextDocument(uri) {
					const embedded = context.getEmbeddedDocument(uri);
					if (embedded) {
						return embedded.document;
					}
					const sourceScript = context.getScript(uri);
					if (sourceScript) {
						return context.documents.get(uri, sourceScript.languageId, sourceScript.snapshot);
					}
				},
			};
			const getCodeActions = codeActions.register(ctx);
			const doCodeActionResolve = codeActionResolve.register(ctx);
			const getDocumentSemanticTokens = semanticTokens.register(ts, ctx);

			/* typescript-language-features is hardcode true */
			const renameInfoOptions = { allowRenameOfImportPath: true };

			let formattingOptions: FormattingOptions | undefined;

			if (created?.setPreferences && context.env.getConfiguration) {
				updatePreferences();
				context.env.onDidChangeConfiguration?.(updatePreferences);

				async function updatePreferences() {
					const preferences = await context.env.getConfiguration<ts.UserPreferences>?.('typescript.preferences');
					if (preferences) {
						created!.setPreferences?.(preferences);
					}
				}
			}

			if (created?.projectUpdated) {
				const sourceScriptNames = new Set<string>();
				const normalizeFileName = sys.useCaseSensitiveFileNames
					? (id: string) => id
					: (id: string) => id.toLowerCase();

				updateSourceScriptFileNames();

				context.env.onDidChangeWatchedFiles?.(params => {
					const someFileCreateOrDeiete = params.changes.some(change =>
						change.type !== 2 satisfies typeof FileChangeType.Changed
					);
					if (someFileCreateOrDeiete) {
						updateSourceScriptFileNames();
					}
					for (const change of params.changes) {
						const fileName = uriConverter.asFileName(URI.parse(change.uri));
						if (sourceScriptNames.has(normalizeFileName(fileName))) {
							created.projectUpdated?.(languageServiceHost.getCurrentDirectory());
						}
					}
				});

				function updateSourceScriptFileNames() {
					sourceScriptNames.clear();
					for (const fileName of languageServiceHost.getScriptFileNames()) {
						const maybeEmbeddedUri = ctx.fileNameToUri(fileName);
						const decoded = context.decodeEmbeddedDocumentUri(maybeEmbeddedUri);
						const uri = decoded ? decoded[0] : maybeEmbeddedUri;
						const sourceScript = context.getScript(uri);
						if (sourceScript?.generated) {
							const tsCode = sourceScript.generated.languagePlugin.typescript?.getServiceScript(
								sourceScript.generated.root,
							);
							if (tsCode) {
								sourceScriptNames.add(normalizeFileName(fileName));
							}
						}
						else if (sourceScript) {
							sourceScriptNames.add(normalizeFileName(fileName));
						}
					}
				}
			}

			return {
				provide: {
					'typescript/languageService': () => languageService,
					'typescript/languageServiceHost': () => languageServiceHost,
					'typescript/documentFileName': uri => ctx.uriToFileName(uri),
					'typescript/documentUri': fileName => ctx.fileNameToUri(fileName),
				},

				dispose() {
					languageService.dispose();
				},

				provideDocumentFormattingEdits(_document, _range, options) {
					formattingOptions = options;
					return undefined;
				},

				provideOnTypeFormattingEdits(_document, _position, _key, options) {
					formattingOptions = options;
					return undefined;
				},

				async provideCompletionItems(document, position, completeContext, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (!await isSuggestionsEnabled(document, context)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const preferences = await getUserPreferences(ctx, document);
					const question = ctx.getQuestion(document, position, true);
					const { fileName, offset } = question;
					const info = safeCall(() =>
						ctx.languageService.getCompletionsAtPosition(fileName, offset, {
							...preferences,
							triggerCharacter: completeContext.triggerCharacter as ts.CompletionsTriggerCharacter,
							triggerKind: completeContext.triggerKind,
						})
					);
					if (info) {
						return convertCompletionInfo<CompletionItemData>(
							ts,
							info,
							question.document,
							position,
							tsEntry => ({
								uri: document.uri,
								fileName,
								offset,
								originalItem: {
									name: tsEntry.name,
									source: tsEntry.source,
									data: tsEntry.data,
									labelDetails: tsEntry.labelDetails,
								},
							}),
						);
					}
				},

				async resolveCompletionItem(item, token) {
					const data: CompletionItemData | undefined = item.data;
					const document = data && ctx.getTextDocument(URI.parse(data.uri));
					if (await isCancellationRequestedWhileSync(token) || !document) {
						return item;
					}
					const [formatOptions, preferences] = await Promise.all([
						getFormatCodeSettings(ctx, document, formattingOptions),
						getUserPreferences(ctx, document),
					]);
					const fileName = ctx.getFileName(document);
					const { offset } = data;
					const details = safeCall(() =>
						ctx.languageService.getCompletionEntryDetails(
							fileName,
							offset,
							data.originalItem.name,
							formatOptions,
							data.originalItem.source,
							preferences,
							data.originalItem.data,
						)
					);
					if (!details) {
						return item;
					}
					if (data.originalItem.labelDetails) {
						item.labelDetails ??= {};
						Object.assign(item.labelDetails, data.originalItem.labelDetails);
					}
					applyCompletionEntryDetails(
						ts,
						item,
						details,
						document,
						ctx.fileNameToUri,
						ctx.getTextDocument,
					);
					const useCodeSnippetsOnMethodSuggest =
						await ctx.env.getConfiguration<boolean>?.(getConfigTitle(document) + '.suggest.completeFunctionCalls')
							?? false;
					const useCodeSnippet = useCodeSnippetsOnMethodSuggest
						&& (
							item.kind === 3 satisfies typeof CompletionItemKind.Function
							|| item.kind === 2 satisfies typeof CompletionItemKind.Method
						);
					if (useCodeSnippet) {
						const shouldCompleteFunction = isValidFunctionCompletionContext(
							ctx.languageService,
							fileName,
							offset,
							document,
						);
						if (shouldCompleteFunction) {
							const { snippet, parameterCount } = snippetForFunctionCall(
								{
									insertText: item.insertText ?? item.textEdit?.newText, // insertText is dropped by LSP in some case: https://github.com/microsoft/vscode-languageserver-node/blob/9b742021fb04ad081aa3676a9eecf4fa612084b4/client/src/common/codeConverter.ts#L659-L664
									label: item.label,
								},
								details.displayParts,
							);
							if (item.textEdit) {
								item.textEdit.newText = snippet;
							}
							if (item.insertText) {
								item.insertText = snippet;
							}
							item.insertTextFormat = 2 satisfies typeof InsertTextFormat.Snippet;
							if (parameterCount > 0) {
								// Fix for https://github.com/microsoft/vscode/issues/104059
								// Don't show parameter hints if "editor.parameterHints.enabled": false
								// if (await getConfiguration('editor.parameterHints.enabled', document.uri)) {
								// 	item.command = {
								// 		title: 'triggerParameterHints',
								// 		command: 'editor.action.triggerParameterHints',
								// 	};
								// }
							}
						}
					}
					return item;

					function isValidFunctionCompletionContext(
						client: ts.LanguageService,
						filepath: string,
						offset: number,
						document: TextDocument,
					): boolean {
						// Workaround for https://github.com/microsoft/TypeScript/issues/12677
						// Don't complete function calls inside of destructive assignments or imports
						try {
							const response = client.getQuickInfoAtPosition(filepath, offset);
							if (response) {
								switch (response.kind) {
									case 'var':
									case 'let':
									case 'const':
									case 'alias':
										return false;
								}
							}
						}
						catch {
							// Noop
						}

						// Don't complete function call if there is already something that looks like a function call
						// https://github.com/microsoft/vscode/issues/18131
						const position = document.positionAt(offset);
						const after = getLineText(document, position.line).slice(position.character);
						return after.match(/^[a-z_$0-9]*\s*\(/gi) === null;
					}
				},

				async provideRenameRange(document, position, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const question = ctx.getQuestion(document, position);
					const renameInfo = safeCall(() =>
						ctx.languageService.getRenameInfo(question.fileName, question.offset, renameInfoOptions)
					);
					if (!renameInfo) {
						return;
					}
					if (!renameInfo.canRename) {
						return { message: renameInfo.localizedErrorMessage };
					}
					return convertTextSpan(renameInfo.triggerSpan, question.document);
				},

				async provideRenameEdits(document, position, newName, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document, true)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const [formatOptions, preferences] = await Promise.all([
						getFormatCodeSettings(ctx, document, formattingOptions),
						getUserPreferences(ctx, document),
					]);
					const fileName = ctx.getFileName(document);
					const offset = document.offsetAt(position);
					const renameInfo = safeCall(() => ctx.languageService.getRenameInfo(fileName, offset, renameInfoOptions));
					if (!renameInfo?.canRename) {
						return;
					}
					if (renameInfo.fileToRename) {
						return renameFile(renameInfo.fileToRename, newName, formatOptions, preferences);
					}

					const entries = ctx.languageService.findRenameLocations(
						fileName,
						offset,
						false,
						false,
						preferences.providePrefixAndSuffixTextForRename,
					);
					if (!entries) {
						return;
					}
					return convertRenameLocations(newName, entries, ctx.fileNameToUri, ctx.getTextDocument);

					function renameFile(
						fileToRename: string,
						newName: string,
						formatOptions: ts.FormatCodeSettings,
						preferences: ts.UserPreferences,
					): WorkspaceEdit | undefined {
						// Make sure we preserve file extension if none provided
						if (!path.extname(newName)) {
							newName += path.extname(fileToRename);
						}
						const dirname = path.dirname(fileToRename);
						const newFilePath = path.join(dirname, newName);
						const response = safeCall(() =>
							ctx.languageService.getEditsForFileRename(fileToRename, newFilePath, formatOptions, preferences)
						);
						if (!response) {
							return;
						}
						const edits = convertFileTextChanges(response, ctx.fileNameToUri, ctx.getTextDocument);
						if (!edits.documentChanges) {
							edits.documentChanges = [];
						}
						edits.documentChanges.push({
							kind: 'rename',
							oldUri: ctx.fileNameToUri(fileToRename).toString(),
							newUri: ctx.fileNameToUri(newFilePath).toString(),
						});
						return edits;
					}
				},

				async provideCodeActions(document, range, context, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					return getCodeActions(document, range, context, formattingOptions);
				},

				async resolveCodeAction(codeAction, token) {
					if (await isCancellationRequestedWhileSync(token)) {
						return codeAction;
					}
					return doCodeActionResolve(codeAction, formattingOptions);
				},

				async provideInlayHints(document, range, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const preferences = await getUserPreferences(ctx, document);
					const question = ctx.getQuestion(document);
					const start = question.document.offsetAt(range.start);
					const end = question.document.offsetAt(range.end);
					const inlayHints = safeCall(() =>
						'provideInlayHints' in ctx.languageService
							? ctx.languageService.provideInlayHints(question.fileName, { start, length: end - start }, preferences)
							: []
					);
					if (!inlayHints) {
						return [];
					}
					const { document: asked } = question;
					return inlayHints
						.filter(({ position }) => !(asked instanceof EarlierDocument && asked.isInserted(position, position)))
						.map(hint => convertInlayHint(hint, asked));
				},

				async provideCallHierarchyItems(document, position, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const question = ctx.getQuestion(document, position);
					const calls = safeCall(() => ctx.languageService.prepareCallHierarchy(question.fileName, question.offset));
					if (!calls) {
						return [];
					}
					const items = Array.isArray(calls) ? calls : [calls];
					return items.map(item => convertCallHierarchyItem(item, question));
				},

				async provideCallHierarchyIncomingCalls(item, token) {
					const document = ctx.getTextDocument(URI.parse(item.uri))!;
					if (await isCancellationRequestedWhileSync(token)) {
						return [];
					}
					const fileName = ctx.getFileName(document);
					const offset = document.offsetAt(item.selectionRange.start);
					const calls = safeCall(() => ctx.languageService.provideCallHierarchyIncomingCalls(fileName, offset));
					if (!calls) {
						return [];
					}
					const items = Array.isArray(calls) ? calls : [calls];
					return items.map(item => convertCallHierarchyIncomingCall(item, ctx));
				},

				async provideCallHierarchyOutgoingCalls(item, token) {
					const document = ctx.getTextDocument(URI.parse(item.uri))!;
					if (await isCancellationRequestedWhileSync(token)) {
						return [];
					}
					const fileName = ctx.getFileName(document);
					const offset = document.offsetAt(item.selectionRange.start);
					const calls = safeCall(() => ctx.languageService.provideCallHierarchyOutgoingCalls(fileName, offset));
					if (!calls) {
						return [];
					}
					const items = Array.isArray(calls) ? calls : [calls];
					return items.map(item => convertCallHierarchyOutgoingCall(item, document, ctx));
				},

				async provideDefinition(document, position, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const question = ctx.getQuestion(document, position);
					const info = safeCall(() =>
						ctx.languageService.getDefinitionAndBoundSpan(question.fileName, question.offset)
					);
					if (!info) {
						return [];
					}
					return convertDefinitionInfoAndBoundSpan(info, question.document, question);
				},

				async provideTypeDefinition(document, position, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const question = ctx.getQuestion(document, position);
					const entries = safeCall(() =>
						ctx.languageService.getTypeDefinitionAtPosition(question.fileName, question.offset)
					);
					if (!entries) {
						return [];
					}
					return entries.map(entry => convertDocumentSpantoLocationLink(entry, question));
				},

				async provideDiagnostics(document, token) {
					return [
						...await provideDiagnosticsWorker(document, token, 'syntactic') ?? [],
						...await provideDiagnosticsWorker(document, token, 'semantic') ?? [],
					];
				},

				async provideHover(document, position, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const question = ctx.getQuestion(document, position);
					const info = safeCall(() => ctx.languageService.getQuickInfoAtPosition(question.fileName, question.offset));
					if (!info) {
						return;
					}
					return convertQuickInfo(ts, info, question.document, question.fileNameToUri, question.getTextDocument);
				},

				async provideImplementation(document, position, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const question = ctx.getQuestion(document, position);
					const entries = safeCall(() =>
						ctx.languageService.getImplementationAtPosition(question.fileName, question.offset)
					);
					if (!entries) {
						return [];
					}
					return entries.map(entry => convertDocumentSpantoLocationLink(entry, question));
				},

				async provideReferences(document, position, referenceContext, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document, true)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const question = ctx.getQuestion(document, position);
					const references = safeCall(() => ctx.languageService.findReferences(question.fileName, question.offset));
					if (!references) {
						return [];
					}
					const result: Location[] = [];
					for (const reference of references) {
						if (referenceContext.includeDeclaration) {
							const definition = convertDocumentSpanToLocation(reference.definition, question);
							if (definition) {
								result.push(definition);
							}
						}
						for (const referenceEntry of reference.references) {
							const reference = convertDocumentSpanToLocation(referenceEntry, question);
							if (reference) {
								result.push(reference);
							}
						}
					}
					return result;
				},

				async provideFileReferences(document, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document, true)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const question = ctx.getQuestion(document);
					const entries = safeCall(() => ctx.languageService.getFileReferences(question.fileName));
					if (!entries) {
						return [];
					}
					return entries.map(entry => convertDocumentSpanToLocation(entry, question));
				},

				async provideDocumentHighlights(document, position, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const { fileName, document: askedDocument, offset } = ctx.getQuestion(document, position);
					const highlights = safeCall(() => ctx.languageService.getDocumentHighlights(fileName, offset, [fileName]));
					if (!highlights) {
						return [];
					}
					const results: DocumentHighlight[] = [];
					for (const highlight of highlights) {
						for (const span of highlight.highlightSpans) {
							results.push(convertHighlightSpan(span, askedDocument));
						}
					}
					return results;
				},

				async provideDocumentSemanticTokens(document, range, legend, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					return getDocumentSemanticTokens(document, range, legend);
				},

				async provideWorkspaceSymbols(query, token) {
					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}
					const items = safeCall(() => ctx.languageService.getNavigateToItems(query));
					if (!items) {
						return [];
					}
					return items
						.filter(item => item.containerName || item.kind !== 'alias')
						.map(item => convertNavigateToItem(item, ctx.getTextDocument(ctx.fileNameToUri(item.fileName))!))
						.filter(item => !!item);
				},

				async provideFileRenameEdits(oldUri, newUri, token) {
					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}
					const document = ctx.getTextDocument(oldUri)!;
					const [formatOptions, preferences] = await Promise.all([
						getFormatCodeSettings(ctx, document, formattingOptions),
						getUserPreferences(ctx, document),
					]);

					const fileToRename = ctx.uriToFileName(oldUri);
					const newFilePath = ctx.uriToFileName(newUri);
					const response = safeCall(() =>
						ctx.languageService.getEditsForFileRename(fileToRename, newFilePath, formatOptions, preferences)
					);
					if (!response?.length) {
						return;
					}

					return convertFileTextChanges(response, ctx.fileNameToUri, ctx.getTextDocument);
				},

				async provideSignatureHelp(document, position, context, token) {
					const uri = URI.parse(document.uri);

					if (!isSemanticDocument(uri, document)) {
						return;
					}

					if (await isCancellationRequestedWhileSync(token)) {
						return;
					}

					const options: ts.SignatureHelpItemsOptions = {};
					if (context?.triggerKind === 1 satisfies typeof SignatureHelpTriggerKind.Invoked) {
						options.triggerReason = {
							kind: 'invoked',
						};
					}
					else if (context?.triggerKind === 2 satisfies typeof SignatureHelpTriggerKind.TriggerCharacter) {
						options.triggerReason = {
							kind: 'characterTyped',
							triggerCharacter: context.triggerCharacter as ts.SignatureHelpTriggerCharacter,
						};
					}
					else if (context?.triggerKind === 3 satisfies typeof SignatureHelpTriggerKind.ContentChange) {
						options.triggerReason = {
							kind: 'retrigger',
							triggerCharacter: context.triggerCharacter as ts.SignatureHelpRetriggerCharacter,
						};
					}

					const { fileName, offset } = ctx.getQuestion(document, position, true);
					const helpItems = safeCall(() => ctx.languageService.getSignatureHelpItems(fileName, offset, options));
					if (!helpItems) {
						return;
					}

					return {
						activeSignature: helpItems.selectedItemIndex,
						activeParameter: helpItems.argumentIndex,
						signatures: helpItems.items.map(item => {
							const signature: SignatureInformation = {
								label: '',
								documentation: undefined,
								parameters: [],
							};
							signature.label += ts.displayPartsToString(item.prefixDisplayParts);
							item.parameters.forEach((p, i, a) => {
								const label = ts.displayPartsToString(p.displayParts);
								const parameter: ParameterInformation = {
									label,
									documentation: ts.displayPartsToString(p.documentation),
								};
								signature.label += label;
								signature.parameters!.push(parameter);
								if (i < a.length - 1) {
									signature.label += ts.displayPartsToString(item.separatorDisplayParts);
								}
							});
							signature.label += ts.displayPartsToString(item.suffixDisplayParts);
							return signature;
						}),
					};
				},
			};

			async function provideDiagnosticsWorker(
				document: TextDocument,
				token: CancellationToken,
				mode: 'syntactic' | 'semantic',
			) {
				const uri = URI.parse(document.uri);

				if (!isSemanticDocument(uri, document)) {
					return;
				}

				if (!await isValidationEnabled(document, context)) {
					return;
				}

				if (mode === 'semantic' && await isCancellationRequestedWhileSync(token)) {
					return;
				}

				const fileName = ctx.getFileName(document);
				const program = ctx.languageService.getProgram();
				const sourceFile = program?.getSourceFile(fileName);
				if (!program || !sourceFile) {
					return [];
				}
				const tsToken: ts.CancellationToken = {
					isCancellationRequested() {
						return ctx.project.typescript?.languageServiceHost.getCancellationToken?.().isCancellationRequested()
							?? false;
					},
					throwIfCancellationRequested() {},
				};
				if (mode === 'syntactic') {
					const syntacticDiagnostics = safeCall(() => program.getSyntacticDiagnostics(sourceFile, tsToken)) ?? [];
					const suggestionDiagnostics = safeCall(() => ctx.languageService.getSuggestionDiagnostics(fileName)) ?? [];

					return [...syntacticDiagnostics, ...suggestionDiagnostics]
						.map(diagnostic => convertDiagnostic(diagnostic, document, ctx.fileNameToUri, ctx.getTextDocument))
						.filter(diagnostic => !!diagnostic);
				}
				else if (mode === 'semantic') {
					const semanticDiagnostics = safeCall(() => program.getSemanticDiagnostics(sourceFile, tsToken)) ?? [];
					const declarationDiagnostics = getEmitDeclarations(program.getCompilerOptions())
						? safeCall(() => program.getDeclarationDiagnostics(sourceFile, tsToken)) ?? []
						: [];

					return [...semanticDiagnostics, ...declarationDiagnostics]
						.map(diagnostic => convertDiagnostic(diagnostic, document, ctx.fileNameToUri, ctx.getTextDocument))
						.filter(diagnostic => !!diagnostic);
				}
			}

			function getEmitDeclarations(compilerOptions: ts.CompilerOptions): boolean {
				return !!(compilerOptions.declaration || compilerOptions.composite);
			}

			function isSemanticDocument(uri: URI, document: TextDocument, withJson = false) {
				const virtualScript = getVirtualScriptByUri(uri);
				if (virtualScript) {
					return true;
				}
				if (withJson && isJsonDocument(document)) {
					return true;
				}
				return isTsDocument(document);
			}

			async function isCancellationRequestedWhileSync(token: CancellationToken) {
				if (sys.sync) {
					let oldSysVersion: number | undefined;
					let newSysVersion = sys.version;
					do {
						oldSysVersion = newSysVersion;
						languageService.getProgram(); // trigger file requests
						newSysVersion = await aggressiveSync(sys.sync);
					}
					while (newSysVersion !== oldSysVersion && !token.isCancellationRequested);
				}
				return token.isCancellationRequested;
			}

			async function aggressiveSync(fn: () => Promise<number>) {
				const promise = fn();
				let newVersion: number | undefined;
				let syncing = true;
				promise.then(version => {
					newVersion = version;
					syncing = false;
				});
				while (syncing) {
					languageService.getProgram(); // trigger file requests before old requests are completed
					await Promise.race([promise, sleep(10)]);
				}
				return newVersion;
			}

			function sleep(ms: number) {
				return new Promise(resolve => setTimeout(resolve, ms));
			}

			function getVirtualScriptByUri(uri: URI): {
				fileName: string;
				code: VirtualCode;
			} | undefined {
				const embedded = context.getEmbeddedDocument(uri);
				if (!embedded) {
					return;
				}
				const { script: { fileName, generated }, code } = embedded;
				if (generated?.languagePlugin.typescript) {
					const { getServiceScript, getExtraServiceScripts } = generated.languagePlugin.typescript;
					if (getServiceScript(generated.root)?.code === code) {
						return { fileName, code };
					}
					for (const extraScript of getExtraServiceScripts?.(fileName, generated.root) ?? []) {
						if (extraScript.code === code) {
							return extraScript;
						}
					}
				}
			}
		},
	};
}

function getBasicTriggerCharacters(tsVersion: string) {
	const triggerCharacters = ['.', '"', "'", '`', '/', '<'];

	// https://github.com/microsoft/vscode/blob/8e65ae28d5fb8b3c931135da1a41edb9c80ae46f/extensions/typescript-language-features/src/languageFeatures/completions.ts#L811-L833
	if (semver.lt(tsVersion, '3.1.0') || semver.gte(tsVersion, '3.2.0')) {
		triggerCharacters.push('@');
	}
	if (semver.gte(tsVersion, '3.8.1')) {
		triggerCharacters.push('#');
	}
	if (semver.gte(tsVersion, '4.3.0')) {
		triggerCharacters.push(' ');
	}

	return triggerCharacters;
}
