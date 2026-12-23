import type * as vscode from '@volar/language-service';
import { transformWorkspaceEdit } from '@volar/language-service';
import * as path from 'path-browserify';
import type * as ts from 'typescript';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { getFormatCodeSettings } from '../configs/getFormatCodeSettings';
import { getUserPreferences } from '../configs/getUserPreferences';
import { ContentModifiedError, safeCall } from '../shared';
import { convertFileTextChanges } from '../utils/lspConverters';
import type { Data, FixAllData, RefactorData } from './codeAction';
import type { SharedContext } from './types';

export function register(ctx: SharedContext) {
	return async (codeAction: vscode.CodeAction, formattingOptions: vscode.FormattingOptions | undefined) => {
		const data: Data = codeAction.data;
		const uri = URI.parse(data.uri);
		const document = ctx.getTextDocument(uri)!;
		const [formatOptions, preferences] = await Promise.all([
			getFormatCodeSettings(ctx, document, formattingOptions),
			getUserPreferences(ctx, document),
		]);

		if (data?.type === 'fixAll') {
			resolveFixAllCodeAction(ctx, codeAction, data, formatOptions, preferences);
		}
		else if (data?.type === 'refactor') {
			if (ctx.getTextDocument(uri)?.version !== data.version) {
				throw new ContentModifiedError(document);
			}
			resolveRefactorCodeAction(ctx, codeAction, data, formatOptions, preferences);
		}
		else if (data?.type === 'organizeImports') {
			resolveOrganizeImportsCodeAction(ctx, codeAction, data, formatOptions, preferences);
		}

		return codeAction;
	};
}

export function resolveFixAllCodeAction(
	ctx: SharedContext,
	codeAction: vscode.CodeAction,
	data: FixAllData,
	formatOptions: ts.FormatCodeSettings,
	preferences: ts.UserPreferences,
) {
	const fixes = data.fixIds.map(fixId =>
		safeCall(() =>
			ctx.languageService.getCombinedCodeFix(
				{ type: 'file', fileName: data.fileName },
				fixId,
				formatOptions,
				preferences,
			)
		)
	);
	const changes = fixes.map(fix => fix?.changes ?? []).flat();
	codeAction.edit = convertFileTextChanges(changes, ctx.fileNameToUri, ctx.getTextDocument);
}

export function resolveRefactorCodeAction(
	ctx: SharedContext,
	codeAction: vscode.CodeAction,
	data: RefactorData,
	formatOptions: ts.FormatCodeSettings,
	preferences: ts.UserPreferences,
) {
	const newFile = data.refactorName === 'Move to a new file' ? getNewFileName(ctx, data) : undefined;
	const editInfo = safeCall(() =>
		ctx.languageService.getEditsForRefactor(
			data.fileName,
			formatOptions,
			data.range,
			newFile ? 'Move to file' : data.refactorName,
			newFile ? 'Move to file' : data.actionName,
			preferences,
			newFile ? { targetFile: newFile } : undefined,
		)
	);
	if (!editInfo) {
		return;
	}
	codeAction.edit = convertFileTextChanges(editInfo.edits, ctx.fileNameToUri, ctx.getTextDocument);
	codeAction.command = createRenameCommand(ctx, editInfo);
}

const newFileExtensions: Record<string, string> = {
	javascript: '.js',
	javascriptreact: '.jsx',
	typescript: '.ts',
	typescriptreact: '.tsx',
};

/**
 * The file that "Move to a new file" makes, when TypeScript cannot name it: it takes the extension from the name of the file, and throws
 * when it does not know that extension (`.astro`). Like the name TypeScript gives, it is that of the first thing that moves.
 */
function getNewFileName(ctx: SharedContext, { fileName, range, uri }: RefactorData) {
	if (/\.[cm]?[jt]sx?$/.test(fileName)) {
		return;
	}
	const moved = ctx.languageService.getNavigationTree(fileName).childItems?.find(({ spans }) =>
		spans.some(({ start, length }) => start <= range.end && start + length >= range.pos)
	);
	const name = moved && /^[\w$]+$/.test(moved.text) ? moved.text : 'newFile';
	const extension = newFileExtensions[ctx.getTextDocument(URI.parse(uri))!.languageId];
	const directory = path.dirname(fileName);
	for (let i = 0;; i++) {
		const newFile = path.join(directory, name + (i ? `.${i}` : '') + extension);
		if (!ctx.languageServiceHost.fileExists(newFile)) {
			return newFile;
		}
	}
}

/** In an edit, the place where the rename starts. No code has this text. */
const renameMark = '\0rename\0';

/**
 * The command that renames what a refactoring gave a name. The editor runs it after the edits, on the file of the user: the place is
 * the one that a mark in the edits has once they went the way of the edits, through Volar and into that file.
 */
function createRenameCommand(ctx: SharedContext, { edits, renameFilename, renameLocation }: ts.RefactorEditInfo) {
	if (renameFilename === undefined || renameLocation === undefined) {
		return;
	}
	const marked = edits.map(edit =>
		edit.fileName === renameFilename
			? { ...edit, textChanges: markPlace(edit.textChanges, renameLocation) }
			: edit
	);
	const edit = transformWorkspaceEdit(
		convertFileTextChanges(marked, ctx.fileNameToUri, ctx.getTextDocument),
		ctx,
		'codeAction',
	);
	for (const change of edit?.documentChanges ?? []) {
		if ('edits' in change && change.edits.some(edit => 'newText' in edit && edit.newText.includes(renameMark))) {
			const { uri } = change.textDocument;
			const document = ctx.getTextDocument(URI.parse(uri))!;
			const text = TextDocument.applyEdits(document, change.edits as vscode.TextEdit[]);
			const place = text.indexOf(renameMark);
			return ctx.commands.rename.create(uri, TextDocument.create(uri, '', 0, text).positionAt(place));
		}
	}
}

/** `changes` with the mark at `location`, which counts in the text after them. It is in the text of one of them: they add the name. */
function markPlace(changes: readonly ts.TextChange[], location: number) {
	let delta = 0;
	return changes.map(({ span, newText }) => {
		const place = location - span.start - delta;
		delta += newText.length - span.length;
		return {
			span,
			newText: place >= 0 && place < newText.length
				? newText.slice(0, place) + renameMark + newText.slice(place)
				: newText,
		};
	});
}

export function resolveOrganizeImportsCodeAction(
	ctx: SharedContext,
	codeAction: vscode.CodeAction,
	data: Data,
	formatOptions: ts.FormatCodeSettings,
	preferences: ts.UserPreferences,
) {
	const changes = safeCall(() =>
		ctx.languageService.organizeImports({ type: 'file', fileName: data.fileName }, formatOptions, preferences)
	);
	codeAction.edit = convertFileTextChanges(changes ?? [], ctx.fileNameToUri, ctx.getTextDocument);
}
