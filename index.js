// OpenCode server plugin: OpenKey in /connect, and an OpenKey provider whose models are the ones the key can reach.
// It needs no @opencode/plugin import: Plugin.define returns the object it is given.
import { BASE_URL, PROVIDER_ID, fetchModels } from "./openkey.js";

const KEY_ENV = "OPENKEY_API_KEY";
// Not OPENKEY_BASE_URL: the OpenKey SDKs read that one as the API root without /v1.
const BASE_URL_ENV = "OPENKEY_OPENCODE_BASE_URL";
// Startup waits for the first read, so it gets a shorter budget than a refresh after a key change.
const STARTUP_TIMEOUT_MS = 4_000;
const REFRESH_TIMEOUT_MS = 10_000;
// A key saved or switched in /connect arrives as one of these.
const KEY_EVENTS = ["credential.updated", "credential.switched"];

async function activeKey(ctx) {
	const connection = await ctx.integration.connection.active(PROVIDER_ID);
	if (!connection) return undefined;
	const credential = await ctx.integration.connection.resolve(connection);
	return credential?.type === "key" && credential.key ? credential.key : undefined;
}

export default {
	id: "openkey.provider",
	async setup(ctx) {
		const baseURL = (process.env[BASE_URL_ENV] || BASE_URL).replace(/\/+$/, "");
		const state = { models: [] };

		await ctx.integration.transform((editor) => {
			editor.update(PROVIDER_ID, (integration) => {
				integration.name = "OpenKey";
			});
			editor.method.update({ integrationID: PROVIDER_ID, method: { type: "key", label: "OpenKey API key" } });
			editor.method.update({ integrationID: PROVIDER_ID, method: { type: "env", names: [KEY_ENV] } });
		});

		const stop = new AbortController();
		// Resolves to the key's models; when the key or the list cannot be read, to the models already read.
		const read = async (timeoutMs) => {
			try {
				const key = await activeKey(ctx);
				if (!key) return [];
				return await fetchModels(baseURL, key, AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)]));
			} catch (err) {
				if (!stop.signal.aborted) console.error(`openkey: model list not refreshed: ${err.message}`);
				return state.models;
			}
		};

		// The first read is awaited so `opencode run` and `opencode models` see the models at startup.
		state.models = await read(STARTUP_TIMEOUT_MS);
		await ctx.provider.transform((editor) => {
			editor.add({
				info: {
					id: PROVIDER_ID,
					integrationID: PROVIDER_ID,
					name: "OpenKey",
					activation: "auto",
					package: "@opencode/ai/providers/openai-compatible",
					settings: { baseURL },
				},
				models: state.models,
			});
		});

		// One loop owns every later read, so two never overlap; it ends when OpenCode unloads the plugin.
		const loop = (async () => {
			for await (const _ of ctx.event.subscribe({ types: KEY_EVENTS, signal: stop.signal })) {
				if (stop.signal.aborted) break;
				state.models = await read(REFRESH_TIMEOUT_MS);
				await ctx.provider.reload();
			}
		})().catch((err) => {
			if (!stop.signal.aborted) console.error(`openkey: model refresh stopped: ${err.message}`);
		});

		return async () => {
			stop.abort();
			await loop;
		};
	},
};
