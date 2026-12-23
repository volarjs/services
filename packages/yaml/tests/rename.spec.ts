import {
	createLanguageService,
	createScriptReader,
	createUriMap,
	type LanguageServiceEnvironment,
} from '@volar/language-service';
import * as ts from 'typescript';
import { expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { create } from '..';

const text = `base: &base
  a: 1
copy: *base
other: *base
`;

function setup() {
	const uri = URI.parse('file:///workspace/config.yaml');
	const snapshot = ts.ScriptSnapshot.fromString(text);
	const env: LanguageServiceEnvironment = { workspaceFolders: [URI.parse('file:///workspace')] };
	const getScript = createScriptReader<URI>(
		[],
		id => ({ id, fileName: id.path, snapshot, languageId: 'yaml' }),
		URI.file,
		createUriMap(),
	);
	return {
		uri,
		document: TextDocument.create(uri.toString(), 'yaml', 0, text),
		service: createLanguageService(getScript, [create()], env, {}),
	};
}

test('an anchor is renamed with its aliases', async () => {
	const { document, service, uri } = setup();
	for (const place of ['&base', '*base']) {
		const position = document.positionAt(text.indexOf(place) + 2);
		expect(document.getText(await service.getRenameRange(uri, position) as any)).toBe('base');
		const edit = await service.getRenameEdits(uri, position, 'common');
		expect(TextDocument.applyEdits(document, edit!.changes![uri.toString()])).toBe(
			text.replace(/([&*])base/g, '$1common'),
		);
	}
});

test('nothing else is renamed', async () => {
	const { document, service, uri } = setup();
	expect(await service.getRenameRange(uri, document.positionAt(text.indexOf('copy')))).toBeUndefined();
});
