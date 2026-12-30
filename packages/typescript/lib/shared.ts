import type { Position, Range, TextDocument } from 'vscode-languageserver-textdocument';

export function getConfigTitle(document: TextDocument) {
	if (document.languageId === 'javascriptreact') {
		return 'javascript';
	}
	if (document.languageId === 'typescriptreact') {
		return 'typescript';
	}
	return document.languageId;
}

export function isTsDocument(document: TextDocument) {
	return document.languageId === 'javascript'
		|| document.languageId === 'typescript'
		|| document.languageId === 'javascriptreact'
		|| document.languageId === 'typescriptreact';
}

export function isJsonDocument(document: TextDocument) {
	return document.languageId === 'json'
		|| document.languageId === 'jsonc';
}

/** Thrown for a request about a text that TypeScript no longer has. `code` is `ContentModified` of LSP. */
export class ContentModifiedError extends Error {
	readonly code = -32801;

	constructor(document: TextDocument) {
		super(`${document.uri} was edited after the request.`);
	}
}

/**
 * `document` for an answer about `newText`, which it was edited to since: its offsets are those in `newText`, and lead to the
 * places in `document`. An offset in what the edit inserted leads to the place of the insertion.
 */
export class EarlierDocument implements TextDocument {
	private readonly start: number;
	private readonly end: number;
	private readonly newEnd: number;
	/** As `start`, `end` and `newEnd`, but with the rest of a word that the edit changed or joined. */
	private readonly words: { start: number; end: number; newEnd: number };

	constructor(private readonly document: TextDocument, newText: string) {
		const text = document.getText();
		const length = Math.min(text.length, newText.length);
		let start = 0;
		while (start < length && text[start] === newText[start]) {
			start++;
		}
		let end = 0;
		while (end < length - start && text[text.length - end - 1] === newText[newText.length - end - 1]) {
			end++;
		}
		this.start = start;
		this.end = text.length - end;
		this.newEnd = newText.length - end;

		if (isWordCharacter(text[start]) || isWordCharacter(newText[start])) {
			while (isWordCharacter(text[start - 1])) {
				start--;
			}
		}
		if (isWordCharacter(text[this.end - 1]) || isWordCharacter(newText[this.newEnd - 1])) {
			while (isWordCharacter(text[text.length - end])) {
				end--;
			}
		}
		this.words = { start, end: text.length - end, newEnd: newText.length - end };
	}

	get uri() {
		return this.document.uri;
	}

	get languageId() {
		return this.document.languageId;
	}

	get version() {
		return this.document.version;
	}

	get lineCount() {
		return this.document.lineCount;
	}

	getText(range?: Range) {
		return this.document.getText(range);
	}

	/** The position of what begins at `offset`. */
	positionAt(offset: number) {
		return this.document.positionAt(
			offset < this.start ? offset : offset >= this.newEnd ? offset - this.newEnd + this.end : this.start,
		);
	}

	/** `end` is where the text before it ends: not at what follows, if the edit deleted something between them. */
	rangeOf(start: number, end: number): Range {
		const endPosition = end <= this.start ? this.document.positionAt(end) : this.positionAt(end);
		return { start: start < end ? this.positionAt(start) : endPosition, end: endPosition };
	}

	offsetAt(position: Position) {
		const offset = this.document.offsetAt(position);
		return offset <= this.start ? offset : offset >= this.end ? offset - this.end + this.newEnd : this.start;
	}

	/**
	 * The offset of the word at `position`, if `ofTextBefore` is not set, else of the text that ends there. Undefined if the edit
	 * replaced that, or if the word is a part of another one now.
	 */
	findOffset(position: Position, ofTextBefore: boolean) {
		const offset = this.document.offsetAt(position);
		if (ofTextBefore) {
			return offset <= this.start ? offset : offset > this.end ? offset - this.end + this.newEnd : undefined;
		}
		const { start, end } = this.words;
		const isAtEnd = !isWordCharacter(this.document.getText()[offset]);
		const isBefore = isAtEnd ? offset <= start : offset < start;
		if (!isBefore && (isAtEnd ? offset <= end : offset < end)) {
			return;
		}
		return isBefore ? offset : offset - this.end + this.newEnd;
	}

	/** Whether the edit made what is from `start` to `end`, offsets in the new text, or a part of it: `document` has no such place. */
	isInserted(start: number, end: number) {
		const { words } = this;
		return start < words.newEnd && end > words.start && (start >= words.start || end <= words.newEnd);
	}
}

function isWordCharacter(character: string | undefined) {
	return character !== undefined && /[\w$]/.test(character);
}

export function safeCall<T>(cb: () => T) {
	try {
		return cb();
	}
	catch {}
}
