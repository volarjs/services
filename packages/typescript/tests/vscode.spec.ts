import { describe, expect, test } from 'vitest';
import { type Configuration, type ConfigurationInspect, createConfigurationMiddleware } from '../vscode';

/**
 * A registered setting in the fake host: its default, an optional user value, and optional
 * values under `"[lang]": { ... }` blocks.
 */
interface Setting {
	default?: unknown;
	user?: unknown;
	languages?: Record<string, unknown>;
}

/**
 * Models `vscode.workspace.getConfiguration(undefined, undefined)`: no resource and no language,
 * which is the scope of every request the service sends. `get` resolves a leaf or a section
 * (user value over default; language blocks do not apply without a language), `inspect` reports
 * where a leaf is set.
 */
function createHost(settings: Record<string, Setting>): Configuration {
	const resolve = (key: string) => settings[key].user !== undefined ? settings[key].user : settings[key].default;
	return {
		get(section) {
			if (section in settings) {
				return resolve(section);
			}
			let result: Record<string, any> | undefined;
			for (const key of Object.keys(settings)) {
				if (key.startsWith(section + '.') && resolve(key) !== undefined) {
					result ??= {};
					const path = key.slice(section.length + 1).split('.');
					let node = result;
					for (const part of path.slice(0, -1)) {
						node = node[part] ??= {};
					}
					node[path[path.length - 1]] = resolve(key);
				}
			}
			return result;
		},
		inspect(section): ConfigurationInspect | undefined {
			const setting = settings[section];
			if (!setting) {
				return undefined;
			}
			return {
				globalValue: setting.user,
				languageIds: setting.languages ? Object.keys(setting.languages) : undefined,
			};
		},
	};
}

/**
 * Sends one `workspace/configuration` request through the middleware. `next` answers like
 * `vscode-languageclient` does: the resolved value of the requested section.
 */
async function request(settings: Record<string, Setting>, section: string) {
	const host = createHost(settings);
	const middleware = createConfigurationMiddleware({
		workspace: { getConfiguration: () => host },
		Uri: { parse: value => value },
	});
	const [result] = await middleware.configuration(
		{ items: [{ section }] },
		undefined,
		params => params.items.map(item => host.get(item.section!)),
	);
	return result;
}

// Default of both `js/ts.format.semicolons` and `typescript.format.semicolons` in VS Code.
const defaultValue = 'ignore';

type UnifiedState = 'unset' | 'default' | 'non-default' | 'language-only';
type OldState = 'unset' | 'default' | 'non-default';

function semicolons(unified: UnifiedState, old: OldState): Record<string, Setting> {
	return {
		'js/ts.format.semicolons': {
			default: defaultValue,
			user: unified === 'default' ? defaultValue : unified === 'non-default' ? 'remove' : undefined,
			languages: unified === 'language-only' ? { python: 'remove' } : undefined,
		},
		'typescript.format.semicolons': {
			default: defaultValue,
			user: old === 'default' ? defaultValue : old === 'non-default' ? 'insert' : undefined,
		},
	};
}

/**
 * Expected values follow `readUnifiedConfig` in microsoft/vscode@104a5494818ac563314eabc59212235439dfeb24
 * (extensions/typescript-language-features/src/utils/configuration.ts): if `js/ts.<key>` has a global,
 * workspace, folder or language value, or any `languageIds`, the resolved `js/ts.<key>` is used;
 * otherwise the resolved `typescript.<key>`. The scope here has no language, so a value set only
 * under `"[python]"` makes the unified setting count as set while the resolved value is its default.
 */
const table: [UnifiedState, OldState, string][] = [
	['unset', 'unset', defaultValue],
	['unset', 'default', defaultValue],
	['unset', 'non-default', 'insert'],
	['default', 'unset', defaultValue],
	['default', 'default', defaultValue],
	['default', 'non-default', defaultValue],
	['non-default', 'unset', 'remove'],
	['non-default', 'default', 'remove'],
	['non-default', 'non-default', 'remove'],
	['language-only', 'unset', defaultValue],
	['language-only', 'default', defaultValue],
	['language-only', 'non-default', defaultValue],
];

describe('workspace/configuration middleware', () => {
	describe.each(table)('js/ts %s, typescript %s', (unified, old, expected) => {
		test('leaf section', async () => {
			expect(await request(semicolons(unified, old), 'typescript.format.semicolons')).toBe(expected);
		});
		test('parent section', async () => {
			expect(await request(semicolons(unified, old), 'typescript.format')).toEqual({ semicolons: expected });
		});
		test('root section', async () => {
			expect(await request(semicolons(unified, old), 'typescript')).toEqual({ format: { semicolons: expected } });
		});
	});

	test('javascript sections follow js/ts too', async () => {
		const settings: Record<string, Setting> = {
			'js/ts.preferences.quoteStyle': { default: 'auto', user: 'single' },
			'javascript.preferences.quoteStyle': { default: 'auto', user: 'double' },
		};
		expect(await request(settings, 'javascript.preferences')).toEqual({ quoteStyle: 'single' });
	});

	test('does not depend on a table of defaults', async () => {
		// The host's default differs from VS Code's today: a value equal to it is still not "set".
		const settings: Record<string, Setting> = {
			'js/ts.format.semicolons': { default: 'remove' },
			'typescript.format.semicolons': { default: defaultValue, user: 'insert' },
		};
		expect(await request(settings, 'typescript.format')).toEqual({ semicolons: 'insert' });
		settings['js/ts.format.semicolons'].user = 'remove';
		expect(await request(settings, 'typescript.format')).toEqual({ semicolons: 'remove' });
	});

	describe('renamed settings', () => {
		const renamed: [unified: string, old: string][] = [
			['js/ts.format.enabled', 'typescript.format.enable'],
			['js/ts.validate.enabled', 'typescript.validate.enable'],
			['js/ts.autoClosingTags.enabled', 'typescript.autoClosingTags'],
			['js/ts.suggest.jsdoc.enabled', 'typescript.suggest.completeJSDocs'],
		];
		test.each(renamed)('%s unset: an old %s: false is still honoured', async (unified, old) => {
			const settings = { [unified]: { default: true }, [old]: { default: true, user: false } };
			expect(await request(settings, old)).toBe(false);
		});
		test.each(renamed)('%s: false answers %s', async (unified, old) => {
			const settings = { [unified]: { default: true, user: false }, [old]: { default: true } };
			expect(await request(settings, old)).toBe(false);
		});
		test('inside the root section', async () => {
			const settings: Record<string, Setting> = {
				'js/ts.format.enabled': { default: true, user: false },
				'js/ts.autoClosingTags.enabled': { default: true, user: false },
				'typescript.format.enable': { default: true },
				'typescript.autoClosingTags': { default: true },
			};
			expect(await request(settings, 'typescript')).toEqual({ format: { enable: false }, autoClosingTags: false });
		});
	});

	test('a unified setting without an old counterpart does not replace an old value', async () => {
		const settings: Record<string, Setting> = {
			'js/ts.tsdk.path': { user: 'other/lib' },
			'typescript.tsdk': { user: 'node_modules/typescript/lib' },
		};
		expect(await request(settings, 'typescript.tsdk')).toBe('node_modules/typescript/lib');
	});

	test('other sections pass through untouched', async () => {
		const settings: Record<string, Setting> = {
			'js/ts.format.semicolons': { default: defaultValue, user: 'remove' },
			'editor.tabSize': { default: 4, user: 2 },
			'vue.format.enable': { default: true, user: false },
		};
		expect(await request(settings, 'editor.tabSize')).toBe(2);
		expect(await request(settings, 'vue.format.enable')).toBe(false);
		expect(await request(settings, 'vue')).toEqual({ format: { enable: false } });
	});
});
