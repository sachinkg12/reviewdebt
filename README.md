# ReviewDebt

**Implementation in progress — under construction.** ReviewDebt is an early open-source developer tool. Interfaces and report formats may change. Treat its findings and model answers as information to investigate, not approval to merge.

ReviewDebt helps you understand a pull request or a committed repository: which components connect, what changed, what evidence is available, and what still needs human attention. Use the local app, command line, GitHub Action, or optional Chrome side panel.

## Current capabilities

- **Explore code visually.** Navigate components and file dependencies, follow colored directional arrows, search files, and open pinned source locations. Static relationships cover supported syntax; dynamic and external consumers may remain unknown.
- **Investigate a PR.** Compare committed revisions, inspect supported declaration and contract changes, review source observations, and generate an optional model explanation.
- **Inspect a repository without a PR.** View current source at one revision, or examine bounded first-parent commit history alongside the current inventory. Historical churn is kept separate from current evidence gaps.
- **Track review evidence.** Import source-bound AI attribution declarations, human range/comment records, and LCOV coverage. Inspect changed-line or current-source gaps and record observations over time.
- **Ask follow-up questions.** Use Claude, GPT, or a configured local model. Attach a whole file, selected lines, pasted text, or supported text files. Inspect the context before explicitly sending it.
- **Keep local history.** Record review decisions and metric observations, export reports, migrate intentionally mapped repository identities, and archive closed scopes.

JavaScript and TypeScript have the richest source analysis. Other registered language and contract adapters provide narrower structural information. Unsupported source, missing evidence, acquisition limits, and unresolved consumers are reported explicitly.

## Run locally

Requirements: Git, npm, and Node.js 24.x or 26+.

```sh
git clone --branch review-det https://github.com/sachinkg12/reviewdebt.git
cd reviewdebt
npm ci
npm run build
node packages/app/dist/index.js serve --repo /absolute/path/to/your/repository
```

Open the loopback address printed by the server. Choose **Inspect repository** for a snapshot/history view, **Analyze revisions** for a local comparison, or **Open GitHub PR** for an explicitly allowed remote repository. Git source is read from committed objects; working-tree edits are not automatically included. Source acquisition does not execute the target application's scripts or tests.

```sh
# Inspect one revision; no PR or model required.
node packages/app/dist/index.js repo-inspect \
  --repo /path/to/repository --ref HEAD --out build/repository.md

# Inspect the latest bounded first-parent history.
node packages/app/dist/index.js repo-history \
  --repo /path/to/repository --to HEAD --max-commits 50 \
  --out build/history.md

# Track recorded evidence gaps for a committed comparison.
node packages/app/dist/index.js debt \
  --repo /path/to/repository --base main --head feature \
  --scope branch:feature --no-cache --out build/debt.md
```

Reports save JSON alongside Markdown. Optional HTML reports contain source and should be handled like the repository itself. Use `node packages/app/dist/index.js --help` and each command's `--help` for available options. `doctor --repo /path/to/repository` checks local configuration without making network or model requests.

## Models and GitHub access

Static inspection works without a provider. Configure the selected provider in the local service process:

| Provider | Configuration variables |
| --- | --- |
| GPT / OpenAI | `OPENAI_API_KEY`, `OPENAI_MODEL` |
| Claude / Anthropic | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` |
| Compatible local model | `LOCAL_MODEL`, `LOCAL_MODEL_BASE_URL` |

Choose an exact model ID supported by your provider. Supply credentials through your own secret-management setup. Never commit credentials or environment files. Model calls can incur provider charges.

For remote PR acquisition, configure `REVIEWDEBT_ALLOWED_GITHUB_REPOSITORIES` as a JSON array of `owner/repository` values. Set `REVIEWDEBT_GITHUB_TOKEN` when authentication is needed. GitHub Enterprise destinations can be configured explicitly. Credentials stay in the host service, rather than the browser extension.

Opening chat, selecting source, and preparing a context preview do not call a model. **Send** transmits the admitted context to the displayed provider destination. Provider retention and handling depend on that provider and your account configuration.

## Evidence and scoring

ReviewDebt measures recorded evidence gaps; it does not detect AI authorship from writing style or measure human review effort. AI origins are supplied declarations/records. A line comment or range attestation is evidence of a recorded interaction, not proof that somebody understood the code. A green CI check is not changed-line coverage.

Missing inputs stay **unknown**. Missing executable instrumentation cannot silently become complete zero debt. Supported non-executable syntax is counted separately. The configurable index is not a defect probability, measured minutes, financial cost, or merge decision. AI attribution is shown as a breakdown rather than an extra penalty.

Use `evidence-create` to bind supplied LCOV, explicit AI declarations, direct review ranges, or current-head GitHub inline comments to pinned source. Use `--coverage-complete` only when the supplied instrumentation records are exhaustive. A file hash binds the record to source; it does not prove that tests executed correctly.

```sh
node packages/app/dist/index.js evidence-create \
  --repo /path/to/repository --ref HEAD \
  --coverage /path/to/lcov.info --out build/evidence.json

node packages/app/dist/index.js repo-inspect \
  --repo /path/to/repository --ref HEAD \
  --evidence build/evidence.json --out build/repository.md
```

`--record` explicitly retains compact observations. The app is session-only by default; persistent app state requires the configured encryption key. CLI metric history is local metadata with restricted permissions. Exports are separate copies. Evidence is never automatically credited to a different commit.

## GitHub Action

The root `action.yml` provides the Action entry point. It can write a PR report, advisory check annotations, and JSON/HTML artifacts. Model access is off unless explicitly configured. Repository permissions and a source checkout must be supplied by the consuming workflow.

The YAML files under `examples/` show workflow configurations. Replace their Action placeholder with `sachinkg12/reviewdebt@review-det`, or pin a reviewed commit for a repeatable setup. Preserve the example's separation between trusted tooling and proposed source. Do not execute proposed PR scripts in a privileged reporting job. Coverage must come from an explicitly selected trusted input.

This is an under-construction integration, not a Marketplace release or a guarantee that every repository configuration works without adjustment.

## Optional Chrome side panel

`npm run build` prepares an unpacked extension in `packages/extension/dist`. It is not automatically installed or registered. The side panel uses a local native-messaging companion; it does not send provider requests directly.

After reviewing and loading the unpacked extension in Chrome, use its extension ID with:

```sh
node packages/app/dist/index.js prepare-native-host \
  --extension-id YOUR_EXTENSION_ID \
  --github-repository owner/repository --repo /path/to/repository \
  --out build/native-host
```

This prepares a launcher and registration JSON only. Register the generated JSON in Chrome's native-messaging host directory for your operating system, then explicitly connect the pane. Launcher preparation supports macOS/Linux; a Windows registration adapter is not included. Provider credentials must be available to the companion process. No Chrome Web Store installation or organization approval is implied.

The extension requests access to the selected tab through user actions; it has no persistent all-site host permission. Its page cannot make direct network requests. Treat selected private code and exports according to your repository's rules.

## Development

```sh
npm run build
npm run typecheck
npm test
npm run schema:check
npm run smoke:review
npm run smoke:chat
```

The smoke checks use disposable local fixtures and scripted providers. Passing them does not establish answer correctness, production safety, or compatibility with a live provider account.

## License

MIT. See [LICENSE](LICENSE).
