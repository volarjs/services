import type { FoldingRangeKind } from '@volar/language-service';
import type { Block, Conditional, Node } from 'muggle-pug' with { 'resolution-mode': 'import' };
import type * as html from 'vscode-html-languageservice';
import type { PugDocument } from '../pugDocument';

export function register() {
	return (pugDoc: PugDocument) => {
		const result: html.FoldingRange[] = [];
		const docEndPos = pugDoc.pugTextDocument.positionAt(pugDoc.pugTextDocument.getText().length);

		if (pugDoc.ast) {
			visitNodes(pugDoc.ast.nodes, findMinimalEndLine(docEndPos.line));
		}

		return result;

		// Pug nests by indentation: a node goes on to the next one beside it. Lines are zero based.
		function visitNodes(nodes: Node[], endLine: number) {
			for (let i = 0; i < nodes.length; i++) {
				const next = i + 1 < nodes.length ? nodes[i + 1] : undefined;
				visitNode(nodes[i], next ? findMinimalEndLine(next.line - 2) : endLine);
			}
		}
		function visitNode(node: Node, endLine: number) {
			if (node.type === 'Block') {
				visitNodes(node.nodes, endLine);
				return;
			}
			// the lines of a text are the content of what it is in
			if (node.type === 'Text') {
				return;
			}
			const startLine = node.line - 1;
			const alternate = 'alternate' in node ? node.alternate : undefined;
			const alternateLine = alternate ? getAlternateLine(alternate) : undefined;
			const ownEndLine = alternateLine === undefined ? endLine : findMinimalEndLine(alternateLine - 1);
			addRange(startLine, ownEndLine, node.type === 'BlockComment' ? 'comment' : undefined);

			if (node.type === 'NamedBlock') {
				visitNodes(node.nodes, ownEndLine);
			}
			else if (node.type === 'Conditional') {
				visitNode(node.consequent, ownEndLine);
			}
			else if ('block' in node && node.block) {
				visitNode(node.block, ownEndLine);
			}

			if (alternate?.type === 'Block') {
				addRange(alternateLine!, endLine);
			}
			if (alternate) {
				visitNode(alternate, endLine);
			}
		}
		function addRange(
			startLine: number,
			endLine: number,
			kind?: typeof FoldingRangeKind.Comment,
		) {
			if (startLine < endLine) {
				result.push({ startLine, endLine, kind });
			}
		}
		/** The line of `else if` or `else`. The AST has no place of an `else`: it is the last line with text before its block. */
		function getAlternateLine(alternate: Conditional | Block) {
			return alternate.type === 'Conditional'
				? alternate.line - 1
				: findMinimalEndLine((alternate.nodes[0] ?? alternate).line - 2);
		}
		function findMinimalEndLine(endLine: number) {
			while (endLine > 0 && getLineText(endLine).trim() === '') {
				endLine--;
			}
			return endLine;
		}
		function getLineText(line: number) {
			if (line === docEndPos.line) {
				return pugDoc.pugTextDocument.getText({
					start: { line: line, character: 0 },
					end: docEndPos,
				});
			}
			const text = pugDoc.pugTextDocument.getText({
				start: { line: line, character: 0 },
				end: { line: line + 1, character: 0 },
			});
			return text.substring(0, text.length - 1);
		}
	};
}
