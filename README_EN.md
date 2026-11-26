<div align="center">
  <img src="icon.svg" alt="Our Free Model — local model console" width="120">

# Our Free Model

[简体中文](README.md) | **English**

  <img alt="License" src="https://img.shields.io/badge/license-MIT-263146?style=flat-square">
  <img alt="Status" src="https://img.shields.io/badge/status-beta-f0a441?style=flat-square">

</div>

> A local model console that merges the anonymous free lanes and account
> channels into one model catalog, plus an OpenAI-compatible local gateway.
>
> The catalog follows the upstream listing; availability is measured from this
> machine's own network egress.

## Quick start

```powershell
npm ci
npm --prefix packages/standalone ci
node scripts/build-standalone-ui.mjs
npm run start:standalone
```

The service uses `~/.our-free-model` and port `18900` by default, with its own
management key and API key. Open the one-time management link printed in the
terminal. If the port is busy, another free port is chosen automatically.

Packaging and the desktop shell are described in [PACKAGING.md](PACKAGING.md);
service options are in [packages/standalone/README.md](packages/standalone/README.md).

## Features

- **Free lanes** — the anonymous Zen pool, no account needed.
- **Account channels** — sign in from the console, manage account pools, model switches and daily credits.
  The console list is authoritative; WorkBuddy / CodeBuddy and Huawei Cloud MaaS are not offered.
- **Model catalog** — channels on the left, models on the right; search, capability and
  availability filters, virtual scrolling, probing and per-model tests.
- **Providers** — 70+ bring-your-own-key providers with enable, test, discovery and Base URL overrides.
- **Routing** — aggregate same-name models across channels, or configure named fallback chains.
- **Client integration** — write the local gateway into Codex CLI and Claude Code configs,
  with drift detection and detach.
- **Local gateway** — Chat Completions, Responses and Anthropic Messages with streaming,
  tool calls and reasoning levels.
- **Usage and logs** — token, speed and time-to-first-token samples, all kept locally.
- **Security** — loopback-only listener, local management key, vendor credentials stored locally.

## Console pages

Overview, Clients, Models, Usage, Providers, Account channels, Route groups, Gateway, Settings.

The desktop shell reuses the same service and management API in a Tauri window.

## Development

```powershell
npm run typecheck:standalone
node scripts/build-standalone-ui.mjs --check
node scripts/build-standalone-channels.mjs
npm run test
npm run test:standalone
npm run test:package
npm run channel-pack
```

## Upstream sources

- Anonymous models come from [OpenCode Zen](https://opencode.ai).
- Account channels follow the original
  [Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model)
  project and its channel pack. See `vendor/channel-pack/NOTICE.md` for sources and licenses.

## Known limitations

- A listed model is not necessarily available right now.
- Vendor login rules, quotas and eligibility are controlled by each vendor.
- This project does not bypass vendor authorization or impersonate vendor clients.

## Disclaimer

For personal study and research only. Follow each vendor's terms. Account risk,
compliance and cost are the user's responsibility.

## Security and privacy

- The management service listens on loopback only; LAN access must be enabled explicitly.
- Settings, credentials, usage and logs stay in the local data directory.
- No vendor keys are bundled; downloaded components are checked by fixed size and SHA-256.

## License

MIT, see [LICENSE](LICENSE). Third-party licenses are in `NOTICE.md` and `vendor/`.

## Thanks

Thanks to the original authors and contributors of
[Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model),
and to the maintainers of the channel packs and free model gateways.