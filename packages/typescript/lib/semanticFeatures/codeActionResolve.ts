import type * as vscode from '@volar/language-service';
import * as path from 'path-browserify';
import type * as ts from 'typescript';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { getFormatCodeSettings } from '../configs/getFormatCodeSettings';
import { getUserPreferences } from '../configs/getUserPreferences';
import { safeCall } from '../shared';
import { convertFileTextChanges } from '../utils/lspConverters';
import type { Data, FixAllData, RefactorData } from './codeAction';
import type { SharedContext } from './types';

export function register(ctx: SharedContext) {
	return async (codeAction: vscode.CodeAction, formattingOptions: vscode.FormattingOptions | undefined) => {
		const data: Data = codeAction.data;
		const document = ctx.getTextDocument(URI.parse(data.uri))!;
		const [formatOptions, preferences] = await Promise.all([
			getFormatCodeSettings(ctx, document, formattingOptions),
			getUserPreferences(ctx, document),
		]);

		if (data?.type === 'fixAll') {
			resolveFixAllCodeAction(ctx, codeAction, data, formatOptions, preferences);
		}
		else if (data?.type === 'refactor') {
			resolveRefactorCodeAction(ctx, codeAction, data, document, formatOptions, preferences);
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
	document: TextDocument,
	formatOptions: ts.FormatCodeSettings,
	preferences: ts.UserPreferences,
) {
	const newFile = data.refactorName === 'Move to a new file' ? getNewFileName(ctx, data, document) : undefined;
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
	if (editInfo.renameLocation !== undefined && editInfo.renameFilename !== undefined) {
		codeAction.command = ctx.commands.rename.create(
			document.uri,
			document.positionAt(editInfo.renameLocation),
		);
	}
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
function getNewFileName(ctx: SharedContext, { fileName, range }: RefactorData, document: TextDocument) {
	if (/\.[cm]?[jt]sx?$/.test(fileName)) {
		return;
	}
	const moved = ctx.languageService.getNavigationTree(fileName).childItems?.find(({ spans }) =>
		spans.some(({ start, length }) => start <= range.end && start + length >= range.pos)
	);
	const name = moved && /^[\w$]+$/.test(moved.text) ? moved.text : 'newFile';
	const extension = newFileExtensions[document.languageId];
	const directory = path.dirname(fileName);
	for (let i = 0;; i++) {
		const newFile = path.join(directory, name + (i ? `.${i}` : '') + extension);
		if (!ctx.languageServiceHost.fileExists(newFile)) {
			return newFile;
		}
	}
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
