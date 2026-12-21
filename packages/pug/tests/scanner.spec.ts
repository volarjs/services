import { describe, expect, test } from 'vitest';
import * as html from 'vscode-html-languageservice';
import { getLanguageService, type PugDocument } from '../lib/languageService';

const pugLs = getLanguageService(html.getLanguageService());
const pugCode = `div#app
  p.text hello
  a(href="/") link
`;

function scanTokens(pugDoc: PugDocument, initialOffset?: number) {
	const scanner = pugLs.createScanner(pugDoc, initialOffset);
	const tokens: [type: html.TokenType, offset: number, end: number, text: string][] = [];
	if (!scanner) {
		return tokens;
	}
	for (let type = scanner.scan(); type !== html.TokenType.EOS; type = scanner.scan()) {
		tokens.push([type, scanner.getTokenOffset(), scanner.getTokenEnd(), scanner.getTokenText()]);
	}
	return tokens;
}

describe('pug scanner', () => {
	const pugDoc = pugLs.parsePugDocument(pugCode);

	test('scans the generated HTML in pug offsets', () => {
		const tokens = scanTokens(pugDoc);
		expect(tokens.some(([type, , , text]) => type === html.TokenType.StartTag && text === 'p')).toBe(true);
		for (const [type, offset, end, text] of tokens) {
			if (type === html.TokenType.StartTag) {
				expect(offset).toBeGreaterThanOrEqual(0);
				expect(pugCode.slice(offset, end)).toBe(text);
			}
		}
	});
});
