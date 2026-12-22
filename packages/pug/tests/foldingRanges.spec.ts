import type { LanguageServiceContext } from '@volar/language-service';
import { expect, test } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { create } from '..';

const context = { env: { workspaceFolders: [] } } as unknown as LanguageServiceContext;

/** What folds in `pugCode`: the first and the last line of each range, and its kind. */
async function fold(pugCode: string) {
	const document = TextDocument.create('file:///a.pug', 'jade', 0, pugCode);
	const lines = pugCode.split('\n').map(line => line.trim());
	const ranges = (await create().create(context).provideFoldingRanges!(document, {} as never))!;
	return ranges.map(({ startLine, endLine, kind }) => [lines[startLine], lines[endLine], ...kind ? [kind] : []]);
}

test('elements and comments fold', async () => {
	expect(
		await fold(`ul
  li
    b one

  li two
//- a
  comment
footer(
  title="a"
)
`),
	).toEqual([
		['ul', 'li two'],
		['li', 'b one'],
		['//- a', 'comment', 'comment'],
		['footer(', ')'],
	]);
});

test('mixins and their calls fold', async () => {
	expect(
		await fold(`mixin item(x)
  li
    b one
  block

+item(1)
  p
    b two
+item(2)
p end
`),
	).toEqual([
		['mixin item(x)', 'block'],
		['li', 'b one'],
		['+item(1)', 'b two'],
		['p', 'b two'],
	]);
});

test('each branch of a conditional folds', async () => {
	expect(
		await fold(`if a
  p
    b one

else if b
  p two
  p three
else

  p four
  p
    b five

p end
`),
	).toEqual([
		['if a', 'b one'],
		['p', 'b one'],
		['else if b', 'p three'],
		['else', 'b five'],
		['p', 'b five'],
	]);
	expect(await fold('unless a\n  p one\np end\n')).toEqual([['unless a', 'p one']]);
});

test('loops fold, and what they show without an item', async () => {
	expect(
		await fold(`ul
  each x in xs
    li one
    li two
  else
    li none
  while y
    li three
`),
	).toEqual([
		['ul', 'li three'],
		['each x in xs', 'li two'],
		['else', 'li none'],
		['while y', 'li three'],
	]);
});

test('the cases of a value fold', async () => {
	expect(
		await fold(`case a
  when 1
    p one
  when 2
  when 3: p two
  default
    p three
`),
	).toEqual([
		['case a', 'p three'],
		['when 1', 'p one'],
		['default', 'p three'],
	]);
});

test('code, blocks to fill and filters fold', async () => {
	expect(
		await fold(`-
  var a = 1
  var b = 2
- xs.forEach(x => {
  p one
- })
block content
  p two
:markdown
  # three
`),
	).toEqual([
		['-', 'var b = 2'],
		['- xs.forEach(x => {', 'p one'],
		['block content', 'p two'],
		[':markdown', '# three'],
	]);
});

test('what is in a line of text does not fold', async () => {
	expect(
		await fold(`p.
  one #[b two] three
  four
| five
| six #[b seven] eight
`),
	).toEqual([['p.', 'four']]);
});
