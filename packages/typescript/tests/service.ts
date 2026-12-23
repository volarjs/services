import {
	type CodeInformation,
	createLanguage,
	createLanguageService,
	createUriMap,
	type LanguagePlugin,
	type LanguageServiceEnvironment,
} from '@volar/language-service';
import { createLanguageServiceHost, createSys, resolveFileLanguageId } from '@volar/typescript';
import * as ts from 'typescript';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { create } from '..';

const allFeatures: CodeInformation = {
	completion: true,
	format: true,
	navigation: true,
	semantic: true,
	structure: true,
	verification: true,
};

/** A language whose files have TypeScript between `<script>` and `</script>`, between lines that only TypeScript sees. */
const hostPlugin: LanguagePlugin<URI> = {
	getLanguageId: uri => uri.path.endsWith('.host') ? 'host' : undefined,
	createVirtualCode(_uri, languageId, snapshot) {
		if (languageId !== 'host') {
			return;
		}
		const text = snapshot.getText(0, snapshot.getLength());
		const start = text.indexOf('<script>') + '<script>'.length;
		const content = text.slice(start, text.indexOf('</script>'));
		const prefix = 'export {};\ndeclare const generated: string;\n';
		return {
			id: 'root',
			languageId: 'host',
			snapshot,
			mappings: [],
			embeddedCodes: [{
				id: 'script',
				languageId: 'typescript',
				snapshot: ts.ScriptSnapshot.fromString(prefix + content + '\nexport default generated;\n'),
				mappings: [{
					sourceOffsets: [start],
					generatedOffsets: [prefix.length],
					lengths: [content.length],
					data: allFeatures,
				}],
			}],
		};
	},
	typescript: {
		extraFileExtensions: [{ extension: 'host', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred }],
		getServiceScript: root => ({
			code: root.embeddedCodes![0],
			extension: '.ts',
			scriptKind: ts.ScriptKind.TS,
		}),
	},
};

/** The language service of a project whose only file is `fileName`. */
export function createService(fileName: string, text: string) {
	const uri = URI.file(`/workspace/${fileName}`);
	const asFileName = (uri: URI) => uri.fsPath.replace(/\\/g, '/');
	const env: LanguageServiceEnvironment = {
		workspaceFolders: [URI.file('/workspace')],
	};
	const uriConverter = { asFileName, asUri: URI.file };
	const sys = createSys(ts.sys, env, () => '/workspace', uriConverter);
	const read = new Set<string>();
	const language = createLanguage<URI>(
		[{ getLanguageId: uri => resolveFileLanguageId(uri.path) }, hostPlugin],
		createUriMap(),
		id => {
			if (read.has(id.toString())) {
				return;
			}
			read.add(id.toString());
			const content = id.toString() === uri.toString() ? text : ts.sys.readFile(asFileName(id));
			if (content !== undefined) {
				language.scripts.set(id, ts.ScriptSnapshot.fromString(content));
			}
		},
	);
	const languageService = createLanguageService(language, create(ts), env, {
		typescript: {
			configFileName: undefined,
			sys,
			uriConverter,
			...createLanguageServiceHost(ts, sys, language, URI.file, {
				getCurrentDirectory: () => '/workspace',
				getCompilationSettings: () => ({
					strict: true,
					types: [],
					lib: ['lib.es5.d.ts'],
					target: ts.ScriptTarget.ES2020,
				}),
				getScriptFileNames: () => [asFileName(uri)],
			}),
		},
	});
	return { uri, languageService, document: TextDocument.create(uri.toString(), '', 0, text) };
}
