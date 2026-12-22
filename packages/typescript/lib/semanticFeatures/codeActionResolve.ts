import type * as vscode from '@volar/language-service';
import { transformWorkspaceEdit } from '@volar/language-service';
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
	const editInfo = safeCall(() =>
		ctx.languageService.getEditsForRefactor(
			data.fileName,
			formatOptions,
			data.range,
			data.refactorName,
			data.actionName,
			preferences,
		)
	);
	if (!editInfo) {
		return;
	}
	codeAction.edit = convertFileTextChanges(editInfo.edits, ctx.fileNameToUri, ctx.getTextDocument);
	codeAction.command = createRenameCommand(ctx, editInfo);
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
