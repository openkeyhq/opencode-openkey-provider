// Offline tests: a loopback server stands in for OpenKey's /v1/models, and a recording
// object stands in for the OpenCode plugin context.
// Run: npm test (Node 22 or later)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

import plugin from "../index.js";
import { fetchModels, toModel } from "../openkey.js";

const ROWS = [
	{
		id: "openai/gpt-5-mini", name: "GPT-5 Mini", output_modalities: ["text"], input_modalities: ["text", "image"],
		context_window: 400000, max_output: 128000,
		capabilities: { tools: true, vision: true, reasoning: true },
		pricing: { prompt_micro_per_mtok: 250000, completion_micro_per_mtok: 2000000, cached_micro_per_mtok: 25000, cache_write_micro_per_mtok: 0 },
	},
	{ id: "meta/no-output-limit", output_modalities: ["text"], context_window: 2000, max_output: 0, capabilities: { tools: true } },
	{ id: "acme/no-context", output_modalities: ["text"], capabilities: { tools: true } },
	{ id: "perplexity/sonar", output_modalities: ["text"], context_window: 128000, max_output: 8000, capabilities: { tools: false } },
	{ id: "google/gemini-2.5-flash-preview-tts", output_modalities: ["audio"], context_window: 8000, max_output: 16000, capabilities: { tools: false } },
	{ id: "openai/text-embedding-3-small", output_modalities: ["embedding"], context_window: 8000, max_output: 0, capabilities: { tools: false } },
];

function serve(status, body, seen) {
	return new Promise((resolve) => {
		const server = createServer((req, res) => {
			seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ""}`);
			res.writeHead(status, { "content-type": "application/json" });
			res.end(typeof body === "string" ? body : JSON.stringify(body));
		});
		server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/v1` }));
	});
}

test("the list holds the text models that take tools and have a context window", async (t) => {
	const seen = [];
	const { server, url } = await serve(200, { object: "list", data: ROWS }, seen);
	t.after(() => server.close());
	const models = await fetchModels(url, "sk-ok-test");
	assert.deepEqual(models.map((m) => m.id), ["openai/gpt-5-mini", "meta/no-output-limit"]);
	assert.deepEqual(seen, ["GET /v1/models Bearer sk-ok-test"]);
});

test("a row maps to OpenCode's Model.Info, with prices in USD per million tokens", () => {
	assert.deepEqual(toModel(ROWS[0]), {
		id: "openai/gpt-5-mini", modelID: "openai/gpt-5-mini", providerID: "openkey", name: "GPT-5 Mini",
		capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
		variants: [], time: { released: 0 },
		cost: [{ input: 0.25, output: 2, cache: { read: 0.025, write: 0 } }],
		status: "active", enabled: true,
		limit: { context: 400000, output: 128000 },
	});
});

test("a row without an output limit or a price gets a safe limit and no cost", () => {
	const m = toModel(ROWS[1]);
	assert.equal(m.name, "meta/no-output-limit");
	assert.deepEqual(m.limit, { context: 2000, output: 2000 });
	assert.deepEqual(m.capabilities.input, ["text"]);
	assert.deepEqual(m.cost, [], "an unpriced row must not read as free");
});

test("a failed or malformed catalog is an error, not an empty list", async (t) => {
	for (const [status, body] of [[401, { error: { message: "bad key" } }], [200, "not json"], [200, { data: "x" }]]) {
		const { server, url } = await serve(status, body, []);
		t.after(() => server.close());
		await assert.rejects(fetchModels(url, "sk-ok-test"));
	}
});

// A recording stand-in for the parts of OpenCode's plugin context the plugin touches.
function fakeContext({ key, events }) {
	const calls = { integration: [], providers: [], reloads: 0 };
	const transforms = [];
	let wake;
	// OpenCode replays every provider transform onto a fresh registry when one is added or reloaded.
	const rebuild = () => {
		calls.providers = [];
		for (const fn of transforms) fn({ add: (p) => calls.providers.push(p) });
	};
	const ctx = {
		integration: {
			transform: async (fn) => {
				fn({
					update: (id, edit) => { const ref = { id, name: id }; edit(ref); calls.integration.push(["update", ref]); },
					method: { update: (m) => calls.integration.push(["method", m]) },
				});
			},
			connection: {
				active: async (id) => (id === "openkey" && key() ? { type: "credential", id: "cred_1", label: "OpenKey", method: "key" } : undefined),
				resolve: async () => (key() ? { type: "key", key: key() } : undefined),
			},
		},
		provider: {
			transform: async (fn) => { transforms.push(fn); rebuild(); },
			reload: async () => {
				calls.reloads++;
				rebuild();
				wake?.();
			},
		},
		event: {
			subscribe: ({ types, signal }) => {
				calls.types = types;
				return (async function* () {
					for (const e of events) yield e;
					if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
				})();
			},
		},
	};
	const reloaded = (n) => new Promise((resolve) => {
		wake = () => { if (calls.reloads >= n) resolve(); };
		wake();
	});
	return { ctx, calls, reloaded };
}

test("the plugin adds OpenKey to /connect and, before setup returns, a provider with the key's models", async (t) => {
	const seen = [];
	const { server, url } = await serve(200, { data: ROWS }, seen);
	t.after(() => server.close());
	process.env.OPENKEY_OPENCODE_BASE_URL = url + "/";
	t.after(() => delete process.env.OPENKEY_OPENCODE_BASE_URL);

	const { ctx, calls } = fakeContext({ key: () => "sk-ok-test", events: [] });
	const cleanup = await plugin.setup(ctx);
	// `opencode run` and `opencode models` list models as soon as plugins are set up.
	const atStartup = calls.providers.map((p) => p.models.length);
	await cleanup();

	assert.deepEqual(calls.integration, [
		["update", { id: "openkey", name: "OpenKey" }],
		["method", { integrationID: "openkey", method: { type: "key", label: "OpenKey API key" } }],
		["method", { integrationID: "openkey", method: { type: "env", names: ["OPENKEY_API_KEY"] } }],
	]);
	assert.deepEqual(atStartup, [2]);
	assert.equal(calls.providers.length, 1);
	const { info, models } = calls.providers[0];
	assert.deepEqual(info, {
		id: "openkey", integrationID: "openkey", name: "OpenKey", activation: "auto",
		package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: url },
	});
	assert.deepEqual(models.map((m) => m.id), ["openai/gpt-5-mini", "meta/no-output-limit"]);
	assert.deepEqual(seen, ["GET /v1/models Bearer sk-ok-test"]);
});

test("a key saved later in /connect reloads the models; a failed read keeps the last list", async (t) => {
	let status = 200;
	const seen = [];
	const server = createServer((req, res) => {
		seen.push(req.headers.authorization ?? "");
		res.writeHead(status, { "content-type": "application/json" });
		res.end(JSON.stringify({ data: ROWS }));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	process.env.OPENKEY_OPENCODE_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
	t.after(() => delete process.env.OPENKEY_OPENCODE_BASE_URL);

	let key;
	const events = [{ type: "credential.updated" }, { type: "credential.switched" }];
	const gate = [];
	const { ctx, calls, reloaded } = fakeContext({ key: () => key, events: [] });
	// Events arrive one by one, after the test has changed the key or the server.
	ctx.event.subscribe = ({ types, signal }) => {
		calls.types = types;
		return (async function* () {
			for (const e of events) { await new Promise((resolve) => gate.push(resolve)); yield e; }
			if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
		})();
	};
	const next = async () => { while (!gate.length) await new Promise((r) => setTimeout(r, 1)); gate.shift()(); };

	const cleanup = await plugin.setup(ctx);
	assert.deepEqual(calls.providers[0].models, [], "no key yet, so no models and no request");
	assert.deepEqual(seen, []);

	key = "sk-ok-saved";
	await next();
	await reloaded(1);
	assert.equal(calls.providers[0].models.length, 2);

	status = 500;
	await next();
	await reloaded(2);
	assert.equal(calls.providers[0].models.length, 2, "an outage keeps the models already read");
	assert.deepEqual(seen, ["Bearer sk-ok-saved", "Bearer sk-ok-saved"]);
	assert.deepEqual(calls.types, ["credential.updated", "credential.switched"]);
	await cleanup();
});

test("a credential store that fails does not stop OpenCode from loading the plugin", async () => {
	const { ctx, calls } = fakeContext({ key: () => "sk-ok-test", events: [] });
	ctx.integration.connection.resolve = async () => { throw new Error("credential store unavailable"); };
	const cleanup = await plugin.setup(ctx);
	await cleanup();
	assert.deepEqual(calls.providers.map((p) => p.models), [[]]);
});
