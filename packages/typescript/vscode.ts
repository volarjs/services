/**
 * Client-side entry for VS Code extensions that use this service through `vscode-languageclient`.
 *
 * VS Code's TypeScript extension replaced the settings `typescript.*` / `javascript.*` by unified
 * `js/ts.*` settings. It reads each value with `readUnifiedConfig`
 * (microsoft/vscode, extensions/typescript-language-features/src/utils/configuration.ts):
 * the `js/ts.*` value wins when the user set it anywhere, else the old per-language value is used.
 * Whether the user set a value is known only in the client (`WorkspaceConfiguration.inspect()`),
 * so this service keeps requesting the old sections and this middleware answers them with the value
 * VS Code's TypeScript extension would use.
 *
 * This file must not import `vscode`: the caller passes its `vscode` module in.
 */

export interface ConfigurationInspect {
	globalValue?: unknown;
	workspaceValue?: unknown;
	workspaceFolderValue?: unknown;
	globalLanguageValue?: unknown;
	workspaceLanguageValue?: unknown;
	workspaceFolderLanguageValue?: unknown;
	languageIds?: readonly string[];
}

export interface Configuration {
	get(section: string): unknown;
	inspect(section: string): ConfigurationInspect | undefined;
}

/**
 * The part of the `vscode` module the middleware uses.
 */
export interface VSCodeApi {
	workspace: {
		getConfiguration(section: undefined, scope?: any): Configuration;
	};
	Uri: {
		parse(value: string): any;
	};
}

interface ConfigurationParams {
	items: { scopeUri?: string; section?: string }[];
}

/**
 * Returns a `workspace` middleware for `vscode-languageclient`'s `LanguageClientOptions.middleware`.
 *
 * @example
 * import * as vscode from 'vscode';
 * import { createConfigurationMiddleware } from 'volar-service-typescript/vscode';
 * const clientOptions = { middleware: { workspace: createConfigurationMiddleware(vscode) } };
 */
export function createConfigurationMiddleware(vscode: VSCodeApi) {
	return {
		async configuration<R>(
			params: ConfigurationParams,
			token: unknown,
			next: (params: ConfigurationParams, token: any) => R,
		): Promise<Awaited<R>> {
			const result = await next(params, token);
			if (!Array.isArray(result)) {
				return result;
			}
			return params.items.map((item, i) =>
				resolveConfiguration(
					item.section,
					result[i],
					vscode.workspace.getConfiguration(
						undefined,
						item.scopeUri ? vscode.Uri.parse(item.scopeUri) : undefined,
					),
				)
			) as Awaited<R>;
		},
	};
}

const unifiedSection = 'js/ts';
const fallbackSections = new Set(['typescript', 'javascript']);

/**
 * Unified settings whose old counterpart has another name (`fallbackSubSectionNameOverride` in
 * VS Code's TypeScript extension). Every other unified setting keeps its name under
 * `typescript.` / `javascript.`.
 */
const renamedSettings: Record<string, string> = {
	'format.enabled': 'format.enable',
	'validate.enabled': 'validate.enable',
	'autoClosingTags.enabled': 'autoClosingTags',
	'suggest.jsdoc.enabled': 'suggest.completeJSDocs',
	'tsserver.checkNpmIsInstalled': 'check.npmIsInstalled',
	'tsserver.npm.path': 'npm',
	'tsserver.maxMemory': 'tsserver.maxTsServerMemory',
	'tsdk.promptToUseWorkspaceVersion': 'enablePromptUseWorkspaceTsdk',
	'tsserver.tracing.enabled': 'tsserver.enableTracing',
};

/**
 * @param section the section that was requested, e.g. `typescript.format`
 * @param value the value VS Code returned for that section
 * @param configuration `vscode.workspace.getConfiguration(undefined, scope)` for the request's scope
 */
export function resolveConfiguration(
	section: string | undefined,
	value: unknown,
	configuration: Configuration,
): unknown {
	if (!section) {
		return value;
	}
	const dot = section.indexOf('.');
	if (!fallbackSections.has(dot === -1 ? section : section.slice(0, dot))) {
		return value;
	}
	const requested = dot === -1 ? '' : section.slice(dot + 1);

	const unifiedKeys = new Set(Object.keys(renamedSettings));
	collectLeaves(configuration.get(unifiedSection + (requested ? '.' + requested : '')), requested, unifiedKeys);

	for (const unifiedKey of unifiedKeys) {
		const key = renamedSettings[unifiedKey] ?? unifiedKey;
		let relative: string;
		if (!requested) {
			relative = key;
		}
		else if (key === requested) {
			relative = '';
		}
		else if (key.startsWith(requested + '.')) {
			relative = key.slice(requested.length + 1);
		}
		else {
			continue;
		}
		if (!isSetByUser(configuration.inspect(`${unifiedSection}.${unifiedKey}`))) {
			continue;
		}
		const unifiedValue = toJSON(configuration.get(`${unifiedSection}.${unifiedKey}`));
		value = relative ? setPath(value, relative.split('.'), unifiedValue) : unifiedValue;
	}
	return value;
}

/**
 * Same test as `hasModifiedValue` in VS Code's TypeScript extension.
 */
function isSetByUser(inspect: ConfigurationInspect | undefined): boolean {
	if (!inspect) {
		return false;
	}
	return (
		inspect.globalValue !== undefined
		|| inspect.workspaceValue !== undefined
		|| inspect.workspaceFolderValue !== undefined
		|| inspect.globalLanguageValue !== undefined
		|| inspect.workspaceLanguageValue !== undefined
		|| inspect.workspaceFolderLanguageValue !== undefined
		|| (inspect.languageIds?.length ?? 0) > 0
	);
}

function collectLeaves(value: unknown, path: string, out: Set<string>) {
	if (isPlainObject(value)) {
		for (const [key, child] of Object.entries(value)) {
			collectLeaves(child, path ? `${path}.${key}` : key, out);
		}
	}
	else if (path) {
		out.add(path);
	}
}

/**
 * Never replaces a value that is not an object by an object: `js/ts.tsdk.path` must not turn the
 * string `typescript.tsdk` into `{ path }`.
 */
function setPath(target: unknown, path: string[], leaf: unknown): unknown {
	if (target !== undefined && !isPlainObject(target)) {
		return target;
	}
	const [key, ...rest] = path;
	const object: Record<string, unknown> = { ...target };
	object[key] = rest.length ? setPath(object[key], rest, leaf) : leaf;
	return object;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toJSON(value: unknown): unknown {
	return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
