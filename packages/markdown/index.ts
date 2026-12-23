import {
	type CodeAction,
	type DocumentSelector,
	type FileChangeType,
	type FileType,
	forEachEmbeddedCode,
	type LanguageServiceContext,
	type LanguageServicePlugin,
	type LanguageServicePluginInstance,
	type LocationLink,
	type ProviderResult,
	type SourceScript,
} from '@volar/language-service';
import { Emitter } from 'vscode-jsonrpc';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type {
	DiagnosticOptions,
	ILogger,
	IMdLanguageService,
	IMdParser,
	ITextDocument,
	IWorkspace,
} from 'vscode-markdown-languageservice';
import { createLanguageService, githubSlugifier, LogLevel } from 'vscode-markdown-languageservice';
import { URI, Utils } from 'vscode-uri';
import MarkdownIt = require('markdown-it');

export interface Provide {
	'markdown/languageService': () => IMdLanguageService;
}

const md = new MarkdownIt();
const organizeLinkDefKind = 'source.organizeLinkDefinitions';

interface OrganizeLinkActionData {
	readonly uri: string;
}

export function create({
	documentSelector = ['markdown'],
	fileExtensions = [
		'md',
		'mkd',
		'mdwn',
		'mdown',
		'markdown',
		'markdn',
		'mdtxt',
		'mdtext',
		'workbook',
	],
	getDiagnosticOptions = async (_document, context) => {
		return await context.env.getConfiguration?.('markdown.validate');
	},
}: {
	documentSelector?: DocumentSelector;
	fileExtensions?: string[];
	getDiagnosticOptions?(
		document: TextDocument,
		context: LanguageServiceContext,
	): ProviderResult<DiagnosticOptions | undefined>;
} = {}): LanguageServicePlugin {
	return {
		name: 'markdown',
		capabilities: {
			codeActionProvider: {
				resolveProvider: true,
				codeActionKinds: [
					organizeLinkDefKind,
					'quickfix',
					'refactor',
				],
			},
			completionProvider: {
				triggerCharacters: ['.', '/', '#'],
			},
			definitionProvider: true,
			diagnosticProvider: {
				interFileDependencies: false,
				workspaceDiagnostics: false,
			},
			documentHighlightProvider: true,
			documentLinkProvider: {
				resolveProvider: true,
			},
			documentSymbolProvider: true,
			foldingRangeProvider: true,
			hoverProvider: true,
			referencesProvider: true,
			fileReferencesProvider: true,
			renameProvider: {
				prepareProvider: true,
			},
			fileRenameEditsProvider: true,
			selectionRangeProvider: true,
			workspaceSymbolProvider: {},
		},
		create(context): LanguageServicePluginInstance<Provide> {
			const logger: ILogger = {
				level: LogLevel.Off,
				log(_logLevel, message) {
					context.env.console?.log(message);
				},
			};
			const parser: IMdParser = {
				slugifier: githubSlugifier,
				async tokenize(document) {
					return md.parse(document.getText(), {});
				},
			};
			const workspace = getMarkdownWorkspace();
			const mdLs = createLanguageService({
				logger,
				parser,
				workspace: workspace.workspace,
			});
			const firedDocumentChanges = new Map<string, number>();
			const fsDocuments = new Map<string, Promise<TextDocument | undefined>>();
			const fileWatcher = context.env.onDidChangeWatchedFiles?.(event => {
				for (const change of event.changes) {
					fsDocuments.delete(change.uri);
				}
			});
			const codeActionDocuments = new Map<string, WeakRef<TextDocument>>();

			return {
				dispose() {
					mdLs.dispose();
					workspace.dispose();
					fileWatcher?.dispose();
				},

				provide: {
					'markdown/languageService': () => mdLs,
				},

				provideCodeActions(document, range, context, token) {
					if (prepare(document)) {
						if (context.only?.some(kind => kind === 'source' || kind.startsWith('source.'))) {
							const action: CodeAction = {
								title: 'Organize link definitions',
								kind: organizeLinkDefKind,
								data: { uri: document.uri } satisfies OrganizeLinkActionData,
							};
							codeActionDocuments.set(action.title, new WeakRef(document));
							return [action];
						}

						return mdLs.getCodeActions(document, range, context, token);
					}
				},

				async resolveCodeAction(codeAction, token) {
					if (codeAction.kind === organizeLinkDefKind) {
						const data = codeAction.data as OrganizeLinkActionData;
						const document = codeActionDocuments.get(codeAction.title)?.deref();
						if (!document) {
							return codeAction;
						}

						const edits = await mdLs.organizeLinkDefinitions(document, { removeUnused: true }, token);
						codeAction.edit = {
							changes: {
								[data.uri]: edits,
							},
						};
						return codeAction;
					}

					return codeAction;
				},

				async provideCompletionItems(document, position, _context, token) {
					if (prepare(document)) {
						const items = await mdLs.getCompletionItems(
							document,
							position,
							{},
							token,
						);
						return {
							isIncomplete: false,
							items,
						};
					}
				},

				async provideDefinition(document, position, token) {
					if (prepare(document)) {
						let locations = await mdLs.getDefinition(document, position, token);

						if (!locations) {
							return;
						}

						if (!Array.isArray(locations)) {
							locations = [locations];
						}

						return locations.map<LocationLink>(location => ({
							targetUri: location.uri,
							targetRange: location.range,
							targetSelectionRange: location.range,
						}));
					}
				},

				async provideDiagnostics(document, token) {
					if (prepare(document)) {
						const configuration = await getDiagnosticOptions(document, context);
						if (configuration) {
							return mdLs.computeDiagnostics(document, configuration, token);
						}
					}
				},

				provideDocumentHighlights(document, position, token) {
					if (prepare(document)) {
						return mdLs.getDocumentHighlights(document, position, token);
					}
				},

				async provideDocumentLinks(document, token) {
					if (prepare(document)) {
						return await mdLs.getDocumentLinks(document, token);
					}
				},

				provideDocumentSymbols(document, token) {
					if (prepare(document)) {
						return mdLs.getDocumentSymbols(
							document,
							{ includeLinkDefinitions: true },
							token,
						);
					}
				},

				provideFileReferences(document, token) {
					if (prepare(document)) {
						return mdLs.getFileReferences(URI.parse(document.uri), token);
					}
				},

				provideFoldingRanges(document, token) {
					if (prepare(document)) {
						return mdLs.getFoldingRanges(document, token);
					}
				},

				provideHover(document, position, token) {
					if (prepare(document)) {
						return mdLs.getHover(document, position, token);
					}
				},

				provideReferences(document, position, referenceContext, token) {
					if (prepare(document)) {
						return mdLs.getReferences(
							document,
							position,
							referenceContext,
							token,
						);
					}
				},

				provideRenameEdits(document, position, newName, token) {
					if (prepare(document)) {
						return mdLs.getRenameEdit(document, position, newName, token);
					}
				},

				provideRenameRange(document, position, token) {
					if (prepare(document)) {
						return mdLs.prepareRename(document, position, token);
					}
				},

				async provideFileRenameEdits(oldUri, newUri, token) {
					const result = await mdLs.getRenameFilesInWorkspaceEdit([{ oldUri, newUri }], token);
					return result?.edit;
				},

				provideSelectionRanges(document, positions, token) {
					if (prepare(document)) {
						return mdLs.getSelectionRanges(document, positions, token);
					}
				},

				provideWorkspaceSymbols(query, token) {
					return mdLs.getWorkspaceSymbols(query, token);
				},

				async resolveDocumentLink(link, token) {
					return await mdLs.resolveDocumentLink(link, token) ?? link;
				},
			};

			function prepare(document: TextDocument) {
				if (matchDocument(documentSelector, document)) {
					if (firedDocumentChanges.get(document.uri) !== document.version) {
						firedDocumentChanges.set(document.uri, document.version);
						workspace.onDidChangeMarkdownDocument.fire(document);
					}
					return true;
				}
				return false;
			}

			function getMarkdownWorkspace() {
				const onDidChangeMarkdownDocument = new Emitter<TextDocument>();
				const onDidCreateMarkdownDocument = new Emitter<TextDocument>();
				const onDidDeleteMarkdownDocument = new Emitter<URI>();
				const { fs, onDidChangeWatchedFiles } = context.env;
				const fileWatcher = onDidChangeWatchedFiles?.(event => {
					for (const change of event.changes) {
						switch (change.type) {
							case 2 satisfies typeof FileChangeType.Changed: {
								const document = getTextDocument(URI.parse(change.uri));
								if (document) {
									onDidChangeMarkdownDocument.fire(document);
								}
								break;
							}
							case 1 satisfies typeof FileChangeType.Created: {
								const document = getTextDocument(URI.parse(change.uri));
								if (document) {
									onDidCreateMarkdownDocument.fire(document);
								}
								break;
							}
							case 3 satisfies typeof FileChangeType.Deleted: {
								onDidDeleteMarkdownDocument.fire(URI.parse(change.uri));
								break;
							}
						}
					}
				});
				const workspace: IWorkspace = {
					async getAllMarkdownDocuments() {
						// TODO: Add opened files (such as untitled files)
						// const openTextDocumentResults = this.documents.all()
						// 	.filter(doc => this.isRelevantMarkdownDocument(doc));

						return (await Promise.all(context.env.workspaceFolders.map(findMarkdownFilesInWorkspace))).flat();
					},

					getContainingDocument(resource) {
						const decoded = context.decodeEmbeddedDocumentUri(resource);
						if (decoded) {
							const [sourceUri] = decoded;
							return {
								uri: sourceUri,
								children: getEmbeddedMarkdownDocuments(context.getScript(sourceUri))
									.map(document => ({ uri: URI.parse(document.uri) })),
							};
						}
					},

					hasMarkdownDocument(resource) {
						const document = getTextDocument(resource);
						return Boolean(document && matchDocument(documentSelector, document));
					},

					onDidChangeMarkdownDocument: onDidChangeMarkdownDocument.event,

					onDidCreateMarkdownDocument: onDidCreateMarkdownDocument.event,

					onDidDeleteMarkdownDocument: onDidDeleteMarkdownDocument.event,

					async openMarkdownDocument(resource) {
						return getTextDocument(resource);
					},

					async readDirectory(resource) {
						const directory = await fs?.readDirectory(resource) ?? [];
						return directory
							.filter(file => file[1] !== 0 satisfies FileType.Unknown)
							.map(([fileName, fileType]) => [
								fileName,
								{ isDirectory: fileType === 2 satisfies FileType.Directory },
							]);
					},

					async stat(resource) {
						const stat = await fs?.stat(resource);
						if (stat?.type === 0 satisfies FileType.Unknown) {
							return;
						}
						return { isDirectory: stat?.type === 2 satisfies FileType.Directory };
					},

					workspaceFolders: context.env.workspaceFolders,
				};

				return {
					workspace,
					onDidChangeMarkdownDocument,
					onDidCreateMarkdownDocument,
					onDidDeleteMarkdownDocument,
					dispose() {
						fileWatcher?.dispose();
						onDidDeleteMarkdownDocument.dispose();
						onDidCreateMarkdownDocument.dispose();
						onDidChangeMarkdownDocument.dispose();
					},
				};
			}

			async function findMarkdownFilesInWorkspace(folder: URI) {
				const { fs } = context.env;
				const files = await fs?.readDirectory(folder) ?? [];
				const docs: ITextDocument[] = [];
				await Promise.all(
					files.map(async ([fileName, fileType]) => {
						if (fileType === 2 satisfies FileType.Directory && fileName !== 'node_modules') {
							for (const doc of await findMarkdownFilesInWorkspace(Utils.joinPath(folder, fileName))) {
								docs.push(doc);
							}
						}
						else if (fileExtensions.some(ext => fileName.endsWith('.' + ext))) {
							const fileUri = Utils.joinPath(folder, fileName);
							const script = context.getScript(fileUri);
							if (script?.generated) {
								docs.push(...getEmbeddedMarkdownDocuments(script));
							}
							else if (script && script.languageId !== 'plaintext') {
								const doc = context.documents.get(script.id, script.languageId, script.snapshot);
								if (matchDocument(documentSelector, doc)) {
									docs.push(doc);
								}
							}
							else {
								let document = fsDocuments.get(fileUri.toString());
								if (!document) {
									document = readMarkdownDocument(fileUri);
									fsDocuments.set(fileUri.toString(), document);
								}
								const doc = await document;
								if (doc) {
									docs.push(doc);
								}
							}
						}
					}),
				);
				return docs;
			}

			function getTextDocument(uri: URI) {
				const embedded = context.getEmbeddedDocument(uri);
				if (embedded) {
					return embedded.document;
				}
				const script = context.getScript(uri);
				if (script) {
					return context.documents.get(uri, script.languageId, script.snapshot);
				}
			}

			function getEmbeddedMarkdownDocuments(script: SourceScript<URI> | undefined) {
				return script?.generated
					? [...forEachEmbeddedCode(script.generated.root)]
						.filter(code => matchDocument(documentSelector, code))
						.map(code => context.getEmbeddedDocument(context.encodeEmbeddedDocumentUri(script.id, code.id)))
						.filter(embedded => embedded !== undefined)
						.map(({ document }) => document)
					: [];
			}

			/** A file that is not open, and that no language plugin takes: its extension says that it is Markdown. */
			async function readMarkdownDocument(uri: URI) {
				const text = await context.env.fs?.readFile(uri);
				return text === undefined ? undefined : TextDocument.create(uri.toString(), 'markdown', 0, text);
			}
		},
	};
}

function matchDocument(selector: DocumentSelector, document: { languageId: string }) {
	for (const sel of selector) {
		if (sel === document.languageId || (typeof sel === 'object' && sel.language === document.languageId)) {
			return true;
		}
	}
	return false;
}
