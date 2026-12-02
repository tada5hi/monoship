# `monoship trust`: trusted publishing setup for workspaces

Date: 2026-12-01
Status: draft, awaiting approval (builder check done)

## Intent

Setting up npm trusted publishing (OIDC) for a monorepo takes many minutes of manual work per release that
introduces new packages (seen in `tada5hi/hapic` and `chamvi/chamvi`). The two slowest steps are:

1. publishing a placeholder for every package that does not exist on npm yet, because npm only allows a
   trusted publisher on an existing package;
2. configuring the trusted publisher for each package (repository, workflow file) on npmjs.com.

`monoship trust` automates both. It is run locally by a maintainer, typically right before merging a
release-please PR that introduces new packages. After it, the existing `monoship` publish step in CI can
publish those packages via OIDC.

## Goals

- One command that finds every publishable workspace package missing on the registry, creates it, and
  configures a GitHub Actions trusted publisher for it.
- No hand-crafted placeholder publishes, no copying OTP codes: each 2FA step is a single "approve" click in
  the browser.
- Trust for packages that already exist, on explicit request (`--package`).
- A `--dryRun` that shows what would happen without any registry writes or 2FA.
- Same programmatic shape as `publish()`: a `trust()` function in the library API, ports with memory adapters.

## Non-goals

- Running in CI. npm requires interactive 2FA for trust changes; this is a local command.
- GitLab or CircleCI trust providers (`npm trust gitlab|circleci`). The design should not block adding them.
- Listing, auditing, or revoking existing trust configs.
- Supporting npm older than 11.15.0 for this command. No fallback logic.
- Changing the existing `monoship` (publish) command or `publish()` behavior.

## Anti-goals

- Never reject the staged placeholder (see Findings): it deletes the package again.
- Never read or store the user's npm auth token; npm handles auth, monoship only relays 2FA approval codes.
- Never call `npm trust list` as a pre-check: it costs an extra browser approval per package. `--package`
  is trusted as the user's statement that the package needs a config (decided 2026-12-01). A rerun with the
  same `--package` creates a duplicate config; the registry accepts up to 10, so this does not error. The
  README documents this.

## Findings from the probe (2026-12-01, npm 11.20.0, package `@tada5hi/monoship-stage-probe`)

These were observed against registry.npmjs.org and drive the design:

| Action | Observed |
|--------|----------|
| `npm stage publish` on a new name | No 2FA. A prerelease stub version requires `--tag`. Status is `validating` for ~40s, then `staged`. npm then creates the package with version `0.0.0-stage`, dist-tag `latest: 0.0.0-stage`, and npm's own "Temporary Holding Version" README. Our stub's content stays hidden in the stage queue. |
| Stage validation time | 40s on the first probe, about 7.5 min on the second (2026-12-01); status `validating` then `staged`. |
| `npm trust github --json` output | Two concatenated JSON documents on stdout: the planned config, then either the error (`EOTP` with `authUrl`/`doneUrl`) or the result. |
| End-to-end (`@tada5hi/monoship-trust-probe`, 2026-12-01) | `monoship trust` staged the placeholder and configured trust with one browser approval. A GitHub Actions OIDC `npm publish` of `0.1.0` then succeeded while the `0.0.0-placeholder` stub was still pending in the stage queue. `latest` moved from `0.0.0-stage` to `0.1.0`; the stub stayed `staged`. |
| `npm trust github <pkg> --repository o/r --file f.yml --allow-publish --yes` | Works on the `0.0.0-stage` package. Requires 2FA. The resulting config has permissions `publish, stage publish` (npm adds stage publish). |
| `_npmUser` of `latest` (2026-12-02) | Public packument data. OIDC publishes show `GitHub Actions <npm-oidc-no-reply@github.com>` (e.g. `monoship`, the probe's `0.1.0`); token publishes show the npm user (e.g. all `@hapic/*`). |
| `npm trust list <pkg> --json` | Requires 2FA too. Output is a JSON object `{ id, type, file, repository, permissions: ["createPackage", "createStagedPackage"] }`. |
| 2FA without a TTY | Fails with `EOTP`. With `--json`, the error body contains `error.authUrl` (browser approval page) and `error.doneUrl`. |
| Polling `doneUrl` | Unauthenticated `GET` returns `202` while pending, `200 { "token": "..." }` after the user approves in the browser. |
| Passing that token | `--otp=<token>` (the `=` form is required; `--otp <token>` is parsed as a positional) makes the command succeed. |
| Reusing the token | Rejected. Each token is single-use. No "skip 2FA for 5 minutes" option was offered on the approval page. |
| `npm stage reject <id>` on the stub | Deletes the stage entry **and unpublishes `0.0.0-stage`**: the packument shows `time.unpublished`, no versions. |

Also from npm docs and changelogs:

- Unvalidated trust configs expire 48 hours after creation; the first successful publish validates them
  ([changelog](https://github.blog/changelog/2026-10-02-unvalidated-npm-trusted-publishing-configurations-now-expire)).
- Up to 10 trust configs per package ([docs](https://docs.npmjs.com/trusted-publishers)); the CLI docs still
  say one. Either way monoship must not create duplicates blindly.
- npm recommends ~2 seconds between bulk `npm trust` calls (rate limiting).

Consequence: one browser approval per package that gets a trust config. Staging costs no approval.

## Approaches considered

| Approach | Trade-off | Decision |
|----------|-----------|----------|
| **A. Drive the npm CLI** (`npm publish`/`npm trust`) | Relies on npm >= 11.15 and its JSON output; npm owns auth and 2FA, no credentials in monoship. | Picked, combined with C. |
| B. Call the registry trust API directly | No npm version dependency, but undocumented API and monoship would handle 2FA and credentials itself. Fragile. | Rejected. |
| **C. Staged publishing for placeholders** | `npm stage publish` creates the package without 2FA; the stub must stay in the queue forever (rejecting deletes the package). Long-term fate of pending stage entries is unknown. | Picked as the placeholder mechanism. |

Chosen: A + C. Placeholders via `npm stage publish`, trust via `npm trust github`, npm >= 11.15.0 required.

## Behavior

### CLI

```bash
monoship trust [--root <path>] [--registry <url>] [--rootPackage]
               [--repository <owner/repo>] [--workflow <file.yml>] [--environment <name>]
               [--package <name>]... [--dryRun]
```

The existing default command (`monoship`, publish) is unchanged. `trust` is a new `cac` subcommand.

| Flag | Meaning |
|------|---------|
| `--root`, `--registry`, `--rootPackage`, `--dryRun` | Same meaning as for publish. |
| `--repository` | GitHub `owner/repo`. Default: parsed from `git remote get-url origin` (https and ssh forms). |
| `--workflow` | Workflow file name (e.g. `release.yml`). Default: auto-detected, see below. |
| `--environment` | Optional GitHub environment, passed as `--environment`. |
| `--package` | Repeatable. Force trust for these existing packages, even when they look configured already. Must name a publishable workspace package; otherwise error before doing anything. |

Example run:

```text
$ monoship trust
ℹ repository: tada5hi/hapic  (from git remote)
ℹ workflow:   release.yml    (runs monoship)
ℹ @hapic/oauth2   missing  → staging placeholder
ℹ @hapic/vault    missing  → staging placeholder
ℹ hapic           published with a token → will trust
⏳ Approve trust for @hapic/oauth2: https://www.npmjs.com/auth/cli/…
✔ @hapic/oauth2  trusted (publish, stage publish)
⏳ Approve trust for @hapic/vault: https://www.npmjs.com/auth/cli/…
✔ @hapic/vault   trusted (publish, stage publish)
⚠ New trust configs expire unless a release publishes within 48h (by 2026-12-03 13:10).
```

### Flow

1. **Preflight.** `npm --version` must be >= 11.15.0, else fail with a clear message. `npm whoami
   --registry <registry>` must succeed, else tell the user to run `npm login`. Resolve repository and
   workflow; fail if either cannot be determined.
2. **Discover packages.** Reuse the workspace discovery of `publish()` (root `package.json`, workspaces glob,
   `isPackagePublishable`). Private packages are skipped. `--registry` must be registry.npmjs.org (staging
   and trust are npm-only features); any other value fails in preflight.
3. **Classify** each publishable package via `npm view <name> --json` (through the npm CLI port, so the
   user's npm auth applies and restricted packages are not mistaken for missing ones; an anonymous registry
   request would return 404 for them):
   - `E404` → **missing**: stage a placeholder, then configure trust.
   - exists and listed in `--package` → configure trust only (also when the only version is `0.0.0-stage`).
   - exists, `latest` published with a token (`_npmUser` is not an OIDC identity) → configure trust only.
     Decision, added 2026-12-02: the publisher is public packument data, so this needs no approval, unlike
     `npm trust list`. A config added since the last release is invisible, so a rerun before the next
     release adds a duplicate config.
   - exists, `latest` published through OIDC (`_npmUser` contains `npm-oidc-no-reply@`) → skipped
     (reason `already publishes via trusted publishing`).
   - exists, not listed, placeholder-only → skipped, reported. This is a package whose only version is `0.0.0-stage`
     (reason `placeholder exists (use --package to configure)`). Decision, changed 2026-12-01 after audit:
     avoids repeated approvals and duplicate configs on every rerun. Recovery after a failed trust is
     explicit: the CLI prints `rerun with --package <name> to retry trust`.
   - A fully unpublished name also returns `E404` from `npm view` (verified on the probe), so it is
     classified missing; if npm then refuses the stage publish, that package fails with npm's message.
4. **Stage placeholders** for all missing packages first (no 2FA, so the user is not interrupted while
   waiting). For each: write a stub to a temp dir and run `npm stage publish --tag placeholder
   --access public --registry <registry> --json` in it. Then wait until the package exists
   (`npm view` succeeds), polling every 10s, up to 15 minutes per package; on timeout report and skip
   trust for it.
5. **Configure trust** sequentially, 2 seconds apart: `npm trust github <name> --repository <r> --file <w>
   [--environment <e>] --allow-publish --yes --json --registry <registry>`, through the 2FA relay below.
6. **Summary**: per package the outcome; if any trust config was created, print the 48h expiry warning with
   the absolute deadline.

A failure for one package (stage, trust, or approval timeout) is reported and the run continues with the
next one. The exit code is non-zero if any package failed.

`--dryRun` runs steps 1 to 3 and prints the plan (what would be staged and trusted). No npm write commands,
no 2FA.

### Placeholder stub

Generated in a fresh temp directory (removed afterwards), never in the workspace:

```json
{
  "name": "<name>",
  "version": "0.0.0-placeholder",
  "description": "Placeholder for trusted publishing setup.",
  "license": "<license of the workspace package, if any>",
  "repository": "<repository of the workspace package, if any>",
  "publishConfig": { "access": "public" }
}
```

plus a one-line `README.md`. The stub content never becomes public as long as it is not approved; npm shows
its own placeholder README for `0.0.0-stage`. `--access public` is passed for scoped packages; for packages
whose `publishConfig.access` is `restricted`, that value is used instead.

The `0.0.0-stage` version stays on the registry with `latest` pointing at it until the first real release.
A real stable publish moves `latest`; a prerelease publish is covered by the existing latest dist-tag
correction in `publish()` (`latest` is a prerelease that is older).

### 2FA relay

Every npm command that may need 2FA (`trust github`) runs with `--json`. If it fails with `error.code ===
'EOTP'` and the error has `authUrl` and `doneUrl`:

1. Print `Approve <action> for <pkg>: <authUrl>` and try to open it in the default browser
   (`open`/`xdg-open`/`start`; failure to open is ignored, the URL is printed anyway).
2. Poll `doneUrl` every 2 seconds (unauthenticated GET). `202` means pending. `200` with `token` ends the
   wait. Give up after 5 minutes.
3. Re-run the same command with `--otp=<token>` appended (always the `=` form).

If the EOTP error lacks the URLs (authenticator-only accounts), fall back to prompting for an OTP code on the
terminal when stdin is a TTY; without a TTY, fail that package with a message to rerun interactively.

### Workflow auto-detection

Scan `<root>/.github/workflows/*.{yml,yaml}`. A workflow "runs monoship" if its text matches `monoship`
(e.g. `npx monoship`, `uses: ...monoship...`) or `dist/cli.mjs` when the root package itself is named
`monoship`. Exactly one match → use it. Zero or several → fail and ask for `--workflow`.

## Architecture

Follows the hexagonal rules in `.agents/architecture.md`.

- **New port `INpmCli`** (`src/core/npm-cli/`) with methods at the level of intent, not raw argv:
  `version()`, `whoami(opts)`, `view(name, opts)`, `stagePublish(dir, opts)`, `trustGithub(name, opts)`. Real adapter
  `NodeNpmCli` uses an injectable `execFn` (same pattern as `NpmCliPublisher`) and implements the 2FA relay
  internally via an injectable `fetchFn` and an `IApprovalPrompt`-style callback (to print/open the URL).
  Memory adapter records calls and can be scripted to return EOTP once, succeed, or fail.
- **`IFileSystem`** gains what the stub and workflow detection need (temp dir creation, directory listing,
  removal) or the trust orchestrator uses `glob` for workflows; builder's call, keep the memory adapter in
  sync.
- **Git remote**: a small port or an injectable function (`getRemoteUrl(cwd)`); parsing of the remote URL is
  pure logic with unit tests.
- **`src/trust.ts`**: `trust(options: TrustOptions): Promise<TrustResult[]>` orchestrator, defaults to real
  adapters like `publish()`. `TrustOptions` and `TrustResult` live in `src/types.ts`.
- **Shared discovery**: extract the workspace discovery from `module.ts` into a function both `publish()`
  and `trust()` use, without changing publish behavior.
- **CLI**: `cli.ts` adds the `trust` subcommand and wires real adapters.

`TrustResult` per package: `{ name, action: 'staged+trusted' | 'trusted' | 'staged' | 'skipped' | 'failed',
reason? }`. `staged` means the placeholder exists but trust failed; retry it with `--package <name>`.
There is no trust id: the `npm trust github --json` success shape was never observed and nothing uses it
(removed 2026-12-01 after audit).

## Testing

- Unit tests with memory adapters only (no `vi.mock`), matching `.agents/testing.md`.
- `NodeNpmCli` tests via fake `execFn`/`fetchFn`: argument building, `--otp=` form, EOTP relay
  (202 → 200), single retry, timeout, missing URLs fallback, JSON parsing of trust output.
- Orchestrator tests: classification (404, exists, `--package`, unpublished name), staging order before
  trust, wait-for-existence timeout, per-package failure continues, dry run makes no write calls, expiry
  warning.
- Pure tests: git remote parsing, workflow detection.
- **First task of the plan, before building ports:** an end-to-end check with a throwaway scoped name
  (not `@tada5hi/monoship-stage-probe`, which is now an unpublished name): stage placeholder, trust, then a
  real OIDC `npm publish` from a GitHub workflow while the stub is still pending. Confirm the publish
  succeeds, `latest` moves to the real version, and the pending stub does not interfere. Also record the
  `npm trust github --json` success output. The probe stopped before the real publish.

## Documentation

- README: a "Trusted publishing setup" section with the command, flags, the 48h rule, and the advice to run
  it right before merging the release PR.
- `.agents/architecture.md` and `.agents/structure.md`: the new port and the stage placeholder invariant
  (never reject the stub).

## Open risks

- **Pending stage entries**: npm's long-term handling of a stage entry that is never approved is unknown. If
  npm later expires it the same way a reject does, the placeholder package could disappear. Accepted risk for
  now; revisit if observed.
- **npm output changes**: the relay depends on `--json` EOTP output (`authUrl`, `doneUrl`) and `doneUrl`
  semantics observed on npm 11.20.0.
- **One approval per package**: unavoidable with today's npm; large first releases need many clicks.

## Builder's calls

- Exact module and file names within the hexagonal layout.
- Opening the browser: implementation and whether to add a `--no-open` flag.
- Polling intervals and timeouts (values above are starting points).
- Console output formatting.
