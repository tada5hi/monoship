# `monoship trust` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `monoship trust` command and `trust()` API that stage placeholders for missing workspace packages via `npm stage publish` and configure GitHub Actions trusted publishers via `npm trust github`, relaying each 2FA step to a browser approval.

**Architecture:** A new hexagonal port `INpmCli` (real adapter `NodeNpmCli` shelling out to npm with `--json`, memory adapter `MemoryNpmCli`) owns every npm interaction including the EOTP browser relay. A `trust()` orchestrator in `src/trust/` reuses workspace discovery extracted from `module.ts`. `cli.ts` gains a `trust` subcommand.

**Tech Stack:** TypeScript (ESM), Node >= 22, cac, vitest, npm CLI >= 11.15.0.

**Spec:** `docs/superpowers/specs/2026-12-01-trust-command-design.md`

## Global Constraints

- npm CLI >= `11.15.0` for `trust`; no fallback logic. Publish command behavior unchanged.
- `--registry` for `trust` must be `https://registry.npmjs.org/` (host `registry.npmjs.org`); otherwise preflight fails.
- Placeholder stub version `0.0.0-placeholder`, staged with `--tag placeholder`. Never run `npm stage reject`.
- Every 2FA-capable npm call passes `--json`; OTP is passed as `--otp=<token>` (always the `=` form).
- Never call `npm trust list`. Never read the user's npm auth token.
- Trust calls are sequential, `2000` ms apart. Approval polling every `2000` ms, timeout `300000` ms. Stage existence polling every `10000` ms, timeout `900000` ms per package.
- Trust permissions flag: `--allow-publish`; always `--yes`.
- Expiry warning: 48 hours after the run, printed as an absolute time, only if at least one trust config was created.
- Hexagonal rules from `.agents/conventions.md`: port in `types.ts`, real + memory adapter, no `vi.mock`, no `instanceof Error` (use `isError`/`isObject`), domain errors extend `BaseError`, class section separators, private fields `readonly`.
- No em or en dashes in any prose (docs, comments, commit messages, PR body).
- Conventional Commits; no AI attribution trailers.

## Review Focus

- `npm view <name> versions --json` prints a **string** (not an array) when a package has exactly one version: treat both shapes. Test in Task 3.
- npm writes `--json` errors to **stdout** of the failed process (the rejected `execFile` error carries `stdout`); stderr has the human text. Parse stdout first, fall back to stderr text. Test in Task 3.
- Approval times out, or `doneUrl` returns a non-200/202 status: that package fails with a clear reason, the run continues. Test in Tasks 4 and 5.
- Git remote missing or not GitHub (e.g. GitLab URL) and no `--repository`: preflight fails naming `--repository`. Test in Tasks 2 and 5.
- `--package` naming a package that is private or not in the workspace: fail before any npm write. Test in Task 5.

---

### Task 1: End-to-end verification against npm (manual, needs the user)

Not code. Confirms the one untested assumption before building: a real OIDC `npm publish` from CI succeeds while the placeholder stub is still pending in the stage queue.

- [ ] **Step 1:** With the user, pick a throwaway scoped name and a repository + workflow that can publish via OIDC (needs `id-token: write` and npm >= 11.5 in the workflow). Ask the user before creating any repository or publishing.
- [ ] **Step 2:** Stage a `0.0.0-placeholder` stub (`npm stage publish --tag placeholder --access public --json`), wait for `npm view <name> --json` to succeed.
- [ ] **Step 3:** `npm trust github <name> --repository <r> --file <w> --allow-publish --yes --json` with the user approving; record the exact stdout JSON on success (decides `NpmTrustResult.id` parsing in Task 3).
- [ ] **Step 4:** Trigger the workflow publishing `<name>@0.1.0` via OIDC. Expected: publish succeeds; `npm view <name> dist-tags --json` shows `latest: 0.1.0`; `npm stage list <name>` still shows the stub (or record what happened).
- [ ] **Step 5:** Record findings in the spec's Findings table and commit (`docs: record trust end-to-end findings`). If the publish fails, stop and report to the user.

### Task 2: Workspace discovery extraction and pure trust helpers

**Files:**
- Create: `src/workspace.ts`, `src/trust/repository.ts`, `src/trust/workflow.ts`, `src/trust/stub.ts`, `src/trust/index.ts`
- Modify: `src/module.ts` (use `readWorkspace`), `src/index.ts` (export `./workspace.ts`, `./trust/index.ts`)
- Modify: `src/core/filesystem/types.ts`, `node.ts`, `memory.ts` (add `readDirectory`)
- Test: `test/unit/workspace.spec.ts`, `test/unit/trust-helpers.spec.ts`

**Interfaces:**
- Produces:
  - `readWorkspace(options: { cwd: string; rootPackage: boolean; fileSystem: IFileSystem }): Promise<Package[]>`: reads root `package.json` (throws `Error('Invalid JSON in package.json at <path>')` as today), includes root when `rootPackage`, reads workspaces, runs `updatePackagesDependencies`. Returns `[]` when no workspaces and `!rootPackage`.
  - `IFileSystem.readDirectory(dirPath: string): Promise<string[]>`: file names (not paths) directly in `dirPath`; `[]` if the directory does not exist.
  - `parseGitHubRepository(remoteUrl: string): string | undefined` returning `owner/repo`.
  - `detectWorkflows(files: Array<{ name: string; content: string }>, options: { rootPackageName?: string }): string[]`
  - `createPlaceholderStub(manifest: PackageJson): { manifest: PackageJson; readme: string }` and `resolveStubAccess(manifest: PackageJson): 'public' | 'restricted'`

- [ ] **Step 1: Write failing tests**

`workspace.spec.ts`: with `MemoryFileSystem` (root `{"name":"root","workspaces":["packages/*"]}`, `packages/a/package.json` `{"name":"a","version":"1.0.0"}`), `readWorkspace({ cwd: '/p', rootPackage: false, fileSystem })` returns one package with `content.name === 'a'`; with `rootPackage: true` returns two, root first; invalid root JSON rejects with `/Invalid JSON in package.json/`.

`trust-helpers.spec.ts`:
```ts
expect(parseGitHubRepository('https://github.com/tada5hi/hapic.git')).toBe('tada5hi/hapic');
expect(parseGitHubRepository('https://github.com/tada5hi/hapic')).toBe('tada5hi/hapic');
expect(parseGitHubRepository('git@github.com:chamvi/chamvi.git')).toBe('chamvi/chamvi');
expect(parseGitHubRepository('ssh://git@github.com/chamvi/chamvi.git')).toBe('chamvi/chamvi');
expect(parseGitHubRepository('git+https://github.com/tada5hi/monoship.git')).toBe('tada5hi/monoship');
expect(parseGitHubRepository('https://gitlab.com/a/b.git')).toBeUndefined();

expect(detectWorkflows([
    { name: 'main.yml', content: 'run: npm test' },
    { name: 'release.yml', content: 'run: npx monoship' },
], {})).toEqual(['release.yml']);
expect(detectWorkflows([{ name: 'release.yml', content: 'run: node ./dist/cli.mjs' }], { rootPackageName: 'monoship' })).toEqual(['release.yml']);
expect(detectWorkflows([{ name: 'release.yml', content: 'run: node ./dist/cli.mjs' }], { rootPackageName: 'other' })).toEqual([]);
expect(detectWorkflows([{ name: 'notes.txt', content: 'monoship' }], {})).toEqual([]); // only .yml/.yaml

const stub = createPlaceholderStub({ name: '@x/a', version: '1.2.3', license: 'MIT', repository: 'r', dependencies: { y: '1' } });
expect(stub.manifest).toEqual({
    name: '@x/a', version: '0.0.0-placeholder',
    description: 'Placeholder for trusted publishing setup.',
    license: 'MIT', repository: 'r', publishConfig: { access: 'public' },
});
expect(stub.readme).toContain('@x/a');
expect(resolveStubAccess({ name: '@x/a', publishConfig: { access: 'restricted' } })).toBe('restricted');
expect(resolveStubAccess({ name: 'a' })).toBe('public');
```
A stub for a manifest without `license`/`repository` omits those keys. `MemoryFileSystem.readDirectory('/p/.github/workflows')` lists `release.yml` for a file `/p/.github/workflows/release.yml` and `[]` for a missing dir.

- [ ] **Step 2: Run** `npm run test -- workspace trust-helpers` → FAIL (modules missing).
- [ ] **Step 3: Implement** the functions above. `module.ts` replaces its inline discovery with `readWorkspace`; `stub.manifest.publishConfig.access` uses `resolveStubAccess`. `NodeFileSystem.readDirectory` uses `fs.promises.readdir` with `withFileTypes`, files only, `ENOENT` → `[]`.
- [ ] **Step 4: Run** `npm run test` → all pass (existing `module.spec.ts` unchanged and green).
- [ ] **Step 5: Commit** `refactor: extract workspace discovery and add trust helpers` (or split into `refactor:` + `feat:` commits).

### Task 3: `INpmCli` port, `NodeNpmCli` (no 2FA relay yet), `MemoryNpmCli`

**Files:**
- Create: `src/core/npm-cli/{types.ts,error.ts,node.ts,memory.ts,index.ts}`
- Modify: `src/core/index.ts`
- Test: `test/unit/npm-cli.spec.ts`

**Interfaces:**
- Consumes: `ExecFn` from `src/core/publisher/types.ts`, `PackageJson`, `BaseError`.
- Produces (in `types.ts`):
```ts
export type NpmCommandOptions = { registry: string };
export type NpmStageStub = { manifest: PackageJson; readme: string };
export type NpmStagePublishOptions = NpmCommandOptions & { tag: string; access: 'public' | 'restricted' };
export type NpmTrustGithubOptions = NpmCommandOptions & { repository: string; workflow: string; environment?: string };
export type NpmTrustResult = { id?: string };
export interface INpmCli {
    version(): Promise<string>;
    whoami(options: NpmCommandOptions): Promise<string>;
    /** Published versions; `undefined` when npm answers E404. */
    view(name: string, options: NpmCommandOptions): Promise<string[] | undefined>;
    stagePublish(stub: NpmStageStub, options: NpmStagePublishOptions): Promise<void>;
    trustGithub(name: string, options: NpmTrustGithubOptions): Promise<NpmTrustResult>;
}
```
  - `NpmCliError extends BaseError` with `code` = npm's error code (`'E404'`, `'EOTP'`, ...) or `'ENPMCLI'` when unknown, `statusCode` 500, optional `cause`, and `detail?: Record<string, unknown>` holding the parsed `error` object (so Task 4 can read `authUrl`/`doneUrl`).
  - `NodeNpmCli` constructor `options: { execFn?: ExecFn; tmpDirFn?: () => Promise<string>; writeFileFn?; rmFn? }` (fs injectables follow `NpmCliPublisher`'s pattern; default `mkdtemp(os.tmpdir()/monoship-stage-)`).
  - `MemoryNpmCli` constructor `options: { npmVersion?: string (default '11.20.0'); user?: string | undefined (default 'tester'); packages?: Record<string, string[]>; failures?: { stagePublish?: Record<string, Error>; trustGithub?: Record<string, Error> }; trustIds?: Record<string, string> }`, public `calls: Array<{ method: keyof INpmCli; name?: string; options?: unknown; stub?: NpmStageStub }>`. `stagePublish` sets `packages[name] = ['0.0.0-stage']`. `whoami` throws `NpmCliError` code `'ENEEDAUTH'` when `user` is `undefined`.

Exact argv (cwd = temp dir for stage, otherwise `process.cwd()`):
- `npm --version`
- `npm whoami --registry <r>`
- `npm view <name> versions --json --registry <r>`
- `npm stage publish --tag <tag> --access <access> --json --registry <r>` (cwd: temp dir with `package.json` and `README.md`; temp dir removed in `finally`)
- `npm trust github <name> --repository <repo> --file <workflow> [--environment <env>] --allow-publish --yes --json --registry <r>`

- [ ] **Step 1: Write failing tests** with a fake `execFn` recording calls (same style as `npm-cli-publisher.spec.ts`):
  - each method's argv equals the list above exactly (environment flag only when given);
  - `view` returns `['1.0.0','1.1.0']` for stdout `["1.0.0","1.1.0"]` and `['0.0.0-stage']` for stdout `"0.0.0-stage"`;
  - `view` returns `undefined` when execFn rejects with `{ stdout: '{"error":{"code":"E404","summary":"Not Found"}}' }`;
  - `trustGithub` rejects with `NpmCliError` `code: 'E403'` when stdout carries that error JSON; rejects with code `'ENPMCLI'` and message from stderr when stdout is not JSON;
  - `stagePublish` writes `package.json` (JSON of stub manifest) and `README.md` into the temp dir, runs there, removes the dir even when exec rejects;
  - `trustGithub` returns `{ id }` from stdout JSON `{"id":"abc",...}` and `{}` when stdout has no id (shape per Task 1 findings);
  - `MemoryNpmCli`: `view` of unknown → `undefined`; after `stagePublish`, `view` → `['0.0.0-stage']`; configured failure rejects; `calls` recorded.
- [ ] **Step 2: Run** `npm run test -- npm-cli.spec` → FAIL.
- [ ] **Step 3: Implement.** One private `run(args, cwd)` that execs and, on rejection, parses `stdout` (then `stderr`) as JSON for `error.code`, throwing `NpmCliError` with `detail`.
- [ ] **Step 4: Run** `npm run test` → PASS.
- [ ] **Step 5: Commit** `feat: add npm cli port for staging and trust`.

### Task 4: 2FA relay in `NodeNpmCli`

**Files:**
- Modify: `src/core/npm-cli/node.ts`, `src/core/npm-cli/types.ts`
- Test: `test/unit/npm-cli-otp.spec.ts`

**Interfaces:**
- Consumes: Task 3 `NodeNpmCli`, `NpmCliError.detail`.
- Produces: added constructor options on `NodeNpmCli`:
```ts
export type NpmApprovalRequest = { packageName: string; action: string; url: string };
fetchFn?: (url: string) => Promise<{ status: number; json(): Promise<unknown> }>;
onApproval?: (request: NpmApprovalRequest) => void | Promise<void>;
promptOtp?: (message: string) => Promise<string | undefined>;
sleep?: (ms: number) => Promise<void>;
approvalTimeoutMs?: number;   // default 300000
pollIntervalMs?: number;      // default 2000
```
Default `fetchFn` = global `fetch`; default `onApproval` = no-op (CLI wires printing + browser open); default `promptOtp` = readline question when `process.stdin.isTTY`, else resolves `undefined`; default `sleep` = `setTimeout` promise.

Relay applies to `trustGithub` only (the only 2FA call). Algorithm:
1. Run command. If it rejects with `NpmCliError` code `'EOTP'`:
2. If `detail.authUrl` and `detail.doneUrl` are strings: `await onApproval({ packageName, action: 'trust', url: authUrl })`, then poll `fetchFn(doneUrl)` every `pollIntervalMs`: `202` → keep waiting; `200` → read `token` from JSON; any other status → throw `NpmCliError` code `'EOTP'`, message `Approval failed for <name> (HTTP <status>)`. Elapsed is counted as the sum of sleeps; exceeding `approvalTimeoutMs` throws `NpmCliError` code `'EOTP'`, message `Approval timed out for <name>`.
3. Else: `promptOtp('One-time password for <name>: ')`; `undefined`/empty → throw `NpmCliError` code `'EOTP'`, message `2FA required for <name>; rerun in an interactive terminal`.
4. Re-run the same argv with `--otp=<token>` appended, once. A second EOTP propagates.

- [ ] **Step 1: Write failing tests** (fake exec scripted per call, fake fetch with queued `{status, body}`, `sleep` that resolves immediately and records ms):
  - EOTP with URLs → `onApproval` called with `{ packageName: 'a', action: 'trust', url: authUrl }`; fetch sequence 202, 202, 200 `{token:'t1'}` → second exec argv ends with `'--otp=t1'`; result returned;
  - fetch 500 → rejects `/Approval failed for a \(HTTP 500\)/`;
  - always 202 with `approvalTimeoutMs: 6000, pollIntervalMs: 2000` → rejects `/Approval timed out for a/` after 3 fetches;
  - EOTP without URLs → `promptOtp` called; returns `'123456'` → retry with `'--otp=123456'`; returns `undefined` → rejects `/rerun in an interactive terminal/`;
  - second EOTP after retry → rejects with code `'EOTP'`, exec called exactly twice.
- [ ] **Step 2: Run** `npm run test -- npm-cli-otp` → FAIL.
- [ ] **Step 3: Implement** as above in a private `withOtp(name, args)` helper.
- [ ] **Step 4: Run** `npm run test` → PASS.
- [ ] **Step 5: Commit** `feat: relay npm 2fa approval through the browser`.

### Task 5: `trust()` orchestrator

**Files:**
- Create: `src/trust/module.ts`, `src/trust/error.ts`
- Modify: `src/types.ts` (add `TrustOptions`, `TrustResult`, `TrustReport`), `src/trust/index.ts`
- Test: `test/unit/trust.spec.ts`

**Interfaces:**
- Consumes: `readWorkspace`, `isPackagePublishable`, `parseGitHubRepository`, `detectWorkflows`, `createPlaceholderStub`, `resolveStubAccess`, `INpmCli`, `MemoryNpmCli`, `IFileSystem.readDirectory`.
- Produces:
```ts
export type TrustOptions = {
    cwd?: string; registry?: string; rootPackage?: boolean;
    repository?: string; workflow?: string; environment?: string;
    packages?: string[]; dryRun?: boolean;
    fileSystem?: IFileSystem; npmCli?: INpmCli; logger?: ILogger;
    gitRemoteFn?: (cwd: string) => Promise<string | undefined>;
    sleep?: (ms: number) => Promise<void>;
    now?: () => Date;
    stageWaitTimeoutMs?: number; stageWaitIntervalMs?: number; trustIntervalMs?: number;
};
export type TrustAction = 'staged+trusted' | 'trusted' | 'staged' | 'skipped' | 'failed';
export type TrustResult = { name: string; action: TrustAction; reason?: string; trustId?: string };
export type TrustReport = { repository: string; workflow: string; dryRun: boolean; results: TrustResult[]; expiresAt?: Date };
export function trust(options?: TrustOptions): Promise<TrustReport>;
export class TrustError extends BaseError {} // code 'ETRUST', statusCode 400
```
Defaults: `NodeFileSystem`, `new NodeNpmCli()`, `NoopLogger`, `gitRemoteFn` = `git remote get-url origin` via `execFile` (rejection → `undefined`), `rootPackage` `true`, registry `REGISTRY_URL`.

Behavior (spec "Flow"):
1. Preflight, all throwing `TrustError` before any npm write: registry host must be `registry.npmjs.org` (`/only registry.npmjs.org/`); `npmCli.version()` must be `semver.gte(v, '11.15.0')` (`/npm >= 11.15.0 is required/`); `whoami` failure → `/run npm login/`; repository = option or `parseGitHubRepository(await gitRemoteFn(cwd))`, missing → `/--repository/`; workflow = option or `detectWorkflows` over `readDirectory(<cwd>/.github/workflows)` contents (read via `readFile`), with `rootPackageName` = root `package.json` name; zero or several → `/--workflow/` (message lists candidates when several); each `--package` must be a publishable workspace package → `/--package <name>/`.
2. Classify each publishable package (`isPackagePublishable`) with `npmCli.view`: `undefined` → stage+trust; `['0.0.0-stage']` → trust; listed in `packages` → trust; else `skipped` with reason `exists (use --package to configure)`.
3. `dryRun`: return results with the planned action (`staged+trusted` / `trusted` / `skipped`) and make **no** `stagePublish`/`trustGithub` calls; no `expiresAt`.
4. Stage all missing packages first (`tag: 'placeholder'`, `access: resolveStubAccess(manifest)`), then for each wait until `view` returns versions (poll `stageWaitIntervalMs`, timeout `stageWaitTimeoutMs` → `failed`, reason `placeholder did not appear within <timeout seconds>s`). Stage error → `failed` with npm's message, no trust attempt.
5. Trust sequentially with `sleep(trustIntervalMs)` between calls (not before the first). Success → `staged+trusted` or `trusted`, `trustId` from result. Trust error after staging → `staged` with reason; otherwise `failed`.
6. `expiresAt = now() + 48h` when any result is `staged+trusted`/`trusted`.
Logger: `info` per classification and step, `success` per trusted package, `warn` per failure.

- [ ] **Step 1: Write failing tests** with `MemoryFileSystem` (root `{"name":"root","private":true,"workspaces":["packages/*"]}`, `/p/.github/workflows/release.yml` containing `npx monoship`), `MemoryNpmCli`, `gitRemoteFn: async () => 'git@github.com:o/r.git'`, `sleep` recording ms, fixed `now`:
  - missing `a` + existing `b` → `a` `staged+trusted`, `b` `skipped`; call order is `stagePublish(a)` before `trustGithub(a)`; `trustGithub` options `{ repository: 'o/r', workflow: 'release.yml', registry }`; stub manifest version `0.0.0-placeholder`; `expiresAt` = now + 48h;
  - two missing packages → both staged before the first `trustGithub`; `sleep` called with `2000` exactly once between the two trust calls;
  - `packages: ['b']` with existing `b` → `trusted`, no `stagePublish`;
  - `view` → `['0.0.0-stage']` → `trusted` without `--package`;
  - private workspace package never appears in results;
  - `dryRun` → planned actions, `calls` has no `stagePublish`/`trustGithub`, no `expiresAt`;
  - stage failure for `a` → `failed`, run continues to `c`; trust failure after staging → `staged`;
  - placeholder never appears (MemoryNpmCli configured so `view` keeps returning `undefined` after staging) with `stageWaitTimeoutMs: 10000, stageWaitIntervalMs: 5000` → `failed` `/did not appear/`;
  - preflight rejections: npm `11.14.0`; `user: undefined`; registry `https://npm.pkg.github.com`; `gitRemoteFn` → `'https://gitlab.com/a/b.git'` without `repository`; no matching workflow; two matching workflows (message contains both names); `packages: ['unknown']`; for each, `calls` has no `stagePublish`/`trustGithub`;
  - explicit `repository`/`workflow`/`environment` options override detection and are passed through.
  `MemoryNpmCli` may need an option to keep a staged package invisible to `view` (e.g. `stageVisibleAfterViews?: number`, `Infinity` for never); add it here with its own test.
- [ ] **Step 2: Run** `npm run test -- trust.spec` → FAIL.
- [ ] **Step 3: Implement** `trust()` per the behavior list.
- [ ] **Step 4: Run** `npm run test` → PASS.
- [ ] **Step 5: Commit** `feat: add trust orchestrator for trusted publishing setup`.

### Task 6: CLI subcommand, docs

**Files:**
- Modify: `src/cli.ts`, `README.md`, `.agents/architecture.md`, `.agents/structure.md`, `.agents/testing.md` (test table and counts)
- Test: build + manual `--help`/`--dryRun` run

**Interfaces:**
- Consumes: `trust()`, `TrustReport`, `NodeNpmCli` options `onApproval`.

CLI: `cli.command('trust', 'Stage placeholders and configure trusted publishing for workspace packages')` with options `--registry` (default `https://registry.npmjs.org/`), `--root` (default cwd), `--rootPackage`, `--repository <repository>`, `--workflow <workflow>`, `--environment <environment>`, `--package <name>` (cac repeatable: normalize string or string[] to string[]), `--dryRun`. Wires `new NodeNpmCli({ onApproval })` where `onApproval` logs `Approve trust for <pkg>: <url>` and tries to open the URL (`open` on darwin, `start` via `cmd /c` on win32, `xdg-open` otherwise; spawn detached, errors ignored). Prints `repository:`/`workflow:` lines, one line per result (`✔` trusted, `ℹ` skipped/planned, `✖` failed/staged with reason), then the expiry warning `New trust configs expire unless a release publishes within 48h (by <expiresAt local string>).` Exit `1` if any result is `failed` or `staged`, or on `TrustError` (message only, stack with `DEBUG`); else `0`. The default (publish) command is unchanged.

Docs: README section "Trusted publishing setup" (what it does, requirements: npm >= 11.15.0, `npm login` with 2FA; flags; one browser approval per package; the 48h rule and advice to run right before merging the release PR; `--package` reruns create duplicate configs; the placeholder `0.0.0-stage` and never rejecting the staged stub). `.agents/architecture.md`: `INpmCli` port section and the invariant "never `npm stage reject` the placeholder; never `npm trust list`". `.agents/structure.md`: new files. Run `npm run lint` (agent-doc size checks); if `architecture.md` exceeds its budget, move the trust detail to `.agents/topics/trust.md` and link it.

- [ ] **Step 1: Implement** the subcommand and docs.
- [ ] **Step 2: Run** `npm run build && node dist/cli.mjs trust --help` → lists all flags; `node dist/cli.mjs --help` still shows the publish options.
- [ ] **Step 3: Run** `node dist/cli.mjs trust --root . --dryRun` in the worktree → prints repository `tada5hi/monoship`, workflow `release.yml`, `monoship` skipped (exists). (Requires `npm login`; if not logged in, expected failure is the `run npm login` message.)
- [ ] **Step 4: Run** `npm run lint && npm run test` → clean, all pass.
- [ ] **Step 5: Commit** `feat: add trust cli command` and `docs: document trusted publishing setup`.
