// OpenKey's /v1/models, read and mapped to OpenCode's Model.Info. No OpenCode imports, so it tests on its own.

export const PROVIDER_ID = "openkey";
export const BASE_URL = "https://api.openkey.ai/v1";
// The whole catalog is under 1 MB; a far larger answer is not a model list, so it is not read into memory.
const MAX_CATALOG_BYTES = 8 << 20;
// A row with no output limit gets one every chat model can return, so a request never asks for more.
const FALLBACK_MAX_TOKENS = 4096;

const positive = (v) => (Number.isInteger(v) && v > 0 ? v : undefined);
// OpenKey prices are micro-USD per million tokens; OpenCode wants USD per million tokens.
const usdPerMillion = (v) => (typeof v === "number" && v > 0 ? v / 1_000_000 : 0);

// Every agent turn carries tool definitions, so speech, embedding, image and no-tool rows would only fail.
// A row without a context window is left out rather than given an invented one.
function servesAgentTurns(row) {
	const outputs = row.output_modalities;
	if (Array.isArray(outputs) && !outputs.includes("text")) return false;
	return row.capabilities?.tools !== false && positive(row.context_window) !== undefined;
}

// Release dates are not in the catalog (its `created` is when OpenKey added the row), so `released` stays 0.
export function toModel(row) {
	const caps = row.capabilities ?? {};
	const price = row.pricing ?? {};
	const context = positive(row.context_window);
	const vision = caps.vision === true || (Array.isArray(row.input_modalities) && row.input_modalities.includes("image"));
	const input = usdPerMillion(price.prompt_micro_per_mtok);
	const output = usdPerMillion(price.completion_micro_per_mtok);
	return {
		id: row.id,
		modelID: row.id,
		providerID: PROVIDER_ID,
		name: typeof row.name === "string" && row.name ? row.name : row.id,
		capabilities: { tools: true, input: vision ? ["text", "image"] : ["text"], output: ["text"] },
		variants: [],
		time: { released: 0 },
		// An unpriced row gets no cost tier, so OpenCode does not show it as free.
		cost: input || output
			? [{ input, output, cache: { read: usdPerMillion(price.cached_micro_per_mtok), write: usdPerMillion(price.cache_write_micro_per_mtok) } }]
			: [],
		status: "active",
		enabled: true,
		limit: { context, output: Math.min(positive(row.max_output) ?? FALLBACK_MAX_TOKENS, context) },
	};
}

async function readCapped(res) {
	if (!res.body) return "";
	const chunks = [];
	let size = 0;
	for await (const chunk of res.body) {
		size += chunk.byteLength;
		if (size > MAX_CATALOG_BYTES) throw new Error(`OpenKey models: response is over ${MAX_CATALOG_BYTES} bytes`);
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

export async function fetchModels(baseUrl, apiKey, signal) {
	const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, {
		headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
		signal,
	});
	if (!res.ok) throw new Error(`OpenKey models: HTTP ${res.status}`);
	const rows = JSON.parse(await readCapped(res))?.data;
	if (!Array.isArray(rows)) throw new Error("OpenKey models: no data list in the response");
	return rows.filter((r) => r && typeof r.id === "string" && servesAgentTurns(r)).map(toModel);
}
