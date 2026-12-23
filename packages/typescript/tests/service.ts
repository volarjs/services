import {
	type CodeInformation,
	createLanguageService,
	createScriptReader,
	createUriMap,
	type LanguagePlugin,
	type LanguageServiceEnvironment,
} from '@volar/language-service';
import { createLanguageServiceHost, createSys } from '@volar/typescript';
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
const hostPlugin: LanguagePlugin = {
	languages: { host: ['.host'] },
	createVirtualCode(_fileName, _languageId, snapshot) {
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
		extraFileExtensions: ['.host'],
		getServiceScript: root => ({
			code: root.embeddedCodes![0],
			extension: '.ts',
			scriptKind: ts.ScriptKind.TS,
		}),
	},
};

/**
 * The language service of a project whose only file is `fileName`. `nextSync` is called once, when a feature waits for the files
 * that TypeScript asked for: where a server handles what arrived since the request.
 */
export function createService(fileName: string, text: string, settings: Record<string, unknown> = {}) {
	const uri = URI.file(`/workspace/${fileName}`);
	const asFileName = (uri: URI) => uri.fsPath.replace(/\\/g, '/');
	const env: LanguageServiceEnvironment = {
		workspaceFolders: [URI.file('/workspace')],
		getConfiguration: async section => settings[section] as any,
		clientCapabilities: {
			textDocument: { codeAction: { resolveSupport: { properties: ['edit', 'command'] } } },
			experimental: { commands: { commands: ['editor.action.rename'] } },
		},
	};
	const uriConverter = { asFileName, asUri: URI.file };
	const sys = createSys(ts.sys, env, () => '/workspace', uriConverter);
	const sync = sys.sync;
	sys.sync = () => {
		service.nextSync?.();
		service.nextSync = undefined;
		return sync();
	};
	let snapshot = ts.ScriptSnapshot.fromString(text);
	let version = 0;
	const libs = createUriMap<ts.IScriptSnapshot>();
	const getScript = createScriptReader<URI>(
		[hostPlugin],
		id => {
			if (id.toString() === uri.toString()) {
				return { id, fileName: asFileName(id), snapshot };
			}
			if (!libs.has(id)) {
				const text = ts.sys.readFile(asFileName(id));
				if (text === undefined) {
					return;
				}
				libs.set(id, ts.ScriptSnapshot.fromString(text));
			}
			return { id, fileName: asFileName(id), snapshot: libs.get(id)! };
		},
		URI.file,
		createUriMap(),
	);
	const languageService = createLanguageService(getScript, create(ts), env, {
		typescript: {
			configFileName: undefined,
			sys,
			uriConverter,
			...createLanguageServiceHost(ts, sys, [hostPlugin], fileName => getScript(URI.file(fileName)), {
				getCurrentDirectory: () => '/workspace',
				getCompilationSettings: () => ({
					strict: true,
					types: [],
					lib: ['lib.es5.d.ts'],
					target: ts.ScriptTarget.ES2020,
				}),
				getScriptFileNames: () => [asFileName(uri)],
				getProjectVersion: () => String(version),
			}),
		},
	});
	const service = {
		uri,
		languageService,
		nextSync: undefined as (() => void) | undefined,
		get document() {
			return TextDocument.create(uri.toString(), '', version, snapshot.getText(0, snapshot.getLength()));
		},
		edit(text: string) {
			snapshot = ts.ScriptSnapshot.fromString(text);
			version++;
		},
	};
	return service;
}
