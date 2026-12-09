# OpenKey provider for OpenCode

Use [OpenKey](https://openkey.ai) models in [OpenCode](https://github.com/anomalyco/opencode) with one OpenKey API key. Models from OpenAI, Anthropic, Google, DeepSeek and more, plus your own provider keys (BYOK), are available through one OpenAI-compatible endpoint.

## Install

Needs OpenCode 2.5 or later (`npm i -g @opencode/cli`).

```bash
opencode plugin add github:openkeyhq/opencode-openkey-provider
opencode auth login openkey      # paste your key from https://openkey.ai/console/keys
opencode run --model openkey/openai/gpt-5-mini "Hello"
```

In the interactive interface, `/connect` and then **OpenKey** does the same as `auth login`, and `/models` lists the OpenKey models.

To use `OPENKEY_API_KEY` instead, give it to the OpenCode server. OpenCode runs one shared background server, and a variable exported in your shell does not reach a server that is already running:

```bash
opencode service set env OPENKEY_API_KEY sk-ok-...
```

Or start a private server with it: `OPENKEY_API_KEY=sk-ok-... opencode --standalone`.

## What the plugin does

- Adds OpenKey to `/connect` and `opencode auth login`, for a key you paste or for `OPENKEY_API_KEY`.
- Adds the `openkey` provider at `https://api.openkey.ai/v1` on OpenCode's own OpenAI-compatible runtime, so streaming, tool calls and usage work the way they do for OpenCode's built-in providers.
- Reads the models your key can reach from OpenKey's `GET /v1/models` when the OpenCode server starts (it waits up to 4 seconds, so `opencode run` and `opencode models` see them) and whenever you save, switch or remove the key. If a read fails, the models already read stay. It offers only text models that take tools, because every agent turn carries tool definitions. Speech, embedding and image models are left out.
- Gives OpenCode each model's context window, output limit, image input and list price. Your OpenKey console is the record of what was billed.

It adds no tools or hooks. Its only background work is waiting for key changes, and it stops when OpenCode unloads the plugin.

## Configuration

| Setting | Default | Purpose |
|---|---|---|
| `OPENKEY_API_KEY` | none | Your OpenKey API key (`sk-ok-…`), if you do not save it with `/connect` |
| `OPENKEY_OPENCODE_BASE_URL` | `https://api.openkey.ai/v1` | Another OpenKey endpoint, such as a regional one, in the `/v1` form |

Set them on the OpenCode server with `opencode service set env <name> <value>`, or pass them to `opencode --standalone`.

The plugin does not read `OPENKEY_BASE_URL`. OpenKey's SDKs use that variable for the API root without `/v1`.

## Development

```bash
npm test    # offline tests, Node 22 or later
```

To run it from a checkout, add the directory to `plugins` in `~/.config/opencode/opencode.jsonc`:

```jsonc
{ "plugins": ["/path/to/opencode-openkey-provider"] }
```
