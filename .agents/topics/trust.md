# Trusted Publishing Setup (`monoship trust`)

`trust()` in `src/trust/module.ts` is the library function behind the `monoship trust` subcommand. The CLI passes an `onApproval` callback and prints the `TrustReport`. Design: `docs/superpowers/specs/2026-12-01-trust-command-design.md`.

## Flow

1. Preflight, before any npm write: registry must be `registry.npmjs.org`, npm >= 11.15.0, `npm whoami` succeeds, repository and workflow resolved (flags, git remote, or workflow detection).
2. Classify each publishable workspace package via `INpmCli.view()` (`npm view <name>@latest versions _npmUser`, pinned to `latest` because an unqualified spec follows a configured `tag`): missing (stage and trust); listed in `--package` (trust); `latest` published by an OIDC identity (`_npmUser` contains `npm-oidc-no-reply@`, skipped as already trusted; the publishing repository is not checked, so moving a package needs `--package`); placeholder-only (skipped); otherwise token-published (trust). Reruns never pick placeholders up automatically: that would repeat approvals and create duplicate configs. A token-published package configured since its last release is indistinguishable and gets a duplicate config on rerun. Recovery after a failed trust is explicit: `--package <name>`, and the CLI prints that hint.
3. `--dryRun` returns the planned actions without any npm write.
4. Stage all missing packages first, wait until each is visible on the registry, then run `npm trust github` per package.
5. Each trust call needs 2FA. `NodeNpmCli` reads `authUrl` and `doneUrl` from the `EOTP` error, calls `onApproval` (the CLI logs and opens the URL; the library default logs, or writes to stderr without a logger), polls `doneUrl` until a wall-clock deadline, then retries with `--otp=<token>`. Without an approval URL it prompts for an OTP on a TTY.

## Invariants

- Never run `npm stage reject` on the staged placeholder: it unpublishes `0.0.0-stage` and deletes the package again.
- Never run `npm trust list` as a pre-check: it costs an extra browser approval per package. A rerun with the same `--package` creates a duplicate config.
- `NodeNpmCli` runs every npm command in the workspace root (`cwd`), including `npm stage publish <stubDir>`, so the project `.npmrc` that made `whoami` pass also authenticates staging.
- Never read or store the npm auth token. npm owns auth; monoship only relays approval tokens, which are single-use.
- New trust configs expire unless a release publishes within 48 hours. The report carries `expiresAt`, counted from the first successful trust call.
- `staged` results (stub exists, trust failed) and `failed` results make the CLI exit with `1`.
