import { describe, expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { EarlierDocument } from '../lib/shared';

/** `|` is the place of the request in the text that it is about, and where TypeScript is asked in the text after the edit. */
describe.each(
	[
		['of the word', false, [
			['x foo|', 'yy foo', 'yy foo|'],
			['fo|', 'foo', undefined],
			['f|oo', 'foox', undefined],
			['|foo', 'xfoo', undefined],
			['x |foo', 'xfoo', undefined],
			['|foo', 'x foo', 'x |foo'],
			['foo|', 'foo x', 'foo| x'],
			['x |foo', 'foo', '|foo'],
			['f(|a)', 'f(b, a)', 'f(b, |a)'],
			['foo|', 'fo', undefined],
			['|foo x', 'bar x', undefined],
			['f|oo x', 'bar x', undefined],
		]],
		['of the text before', true, [
			['x foo|', 'yy foo', 'yy foo|'],
			['fo|', 'foo', 'fo|o'],
			['a.|', 'a.b.c', 'a.|b.c'],
			['f(|a)', 'f(b, a)', 'f(|b, a)'],
			['foo|', 'fo', undefined],
			['foo.|', 'bar.', 'bar.|'],
		]],
	] as const,
)('the place %s', (_, ofTextBefore, cases) => {
	test.each(cases)('%s -> %s', (text, newText, expected) => {
		const document = TextDocument.create('', '', 0, text.replace('|', ''));
		const offset = new EarlierDocument(document, newText)
			.findOffset(document.positionAt(text.indexOf('|')), ofTextBefore);
		expect(offset === undefined ? undefined : newText.slice(0, offset) + '|' + newText.slice(offset)).toBe(expected);
	});
});

test.each([
	['foo bar', '[bar]', 'foo [bar]'],
	['foo bar', '[foo]', '[foo] bar'],
	['fo', '[foo]', '[fo]'],
	['foo', 'x [foo]', '[foo]'],
	['a b', 'a x[y]z b', 'a []b'],
	['a x b', 'a []b', 'a []x b'],
])('%s has the place of %s', (text, found, expected) => {
	const document = TextDocument.create('', '', 0, text);
	const range = new EarlierDocument(document, found.replace(/[[\]]/g, ''))
		.rangeOf(found.indexOf('['), found.indexOf(']') - 1);
	const [start, end] = [range.start, range.end].map(position => document.offsetAt(position));
	expect(`${text.slice(0, start)}[${text.slice(start, end)}]${text.slice(end)}`).toBe(expected);
});

test.each([
	['foo', 'x[y]z', true],
	['foo', '[foox]', true],
	['x foo', '[xfoo]', true],
	['foo bar', '[foo] x', false],
	['foo', 'x[] foo', true],
	['foo', '[]x foo', false],
	['f(a)', '[f(b)]', false],
])('%s was edited, and has %s not any more: %s', (text, found, expected) => {
	const earlier = new EarlierDocument(TextDocument.create('', '', 0, text), found.replace(/[[\]]/g, ''));
	expect(earlier.isInserted(found.indexOf('['), found.indexOf(']') - 1)).toBe(expected);
});
