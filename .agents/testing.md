# Testing

## Test Framework

The project uses **Vitest** with its configured TypeScript transform and the v8 coverage provider.

## Running Tests

```bash
# Run all tests
npm run test

# Run tests with coverage
npm run test:coverage
```

## Configuration

Test configuration is in `test/vitest.config.ts`. Tests are located in `test/unit/` and follow the `*.spec.ts` naming convention.

## Test Structure

```
test/
├── unit/
│   ├── module.spec.ts              # Publish orchestrator (21 tests)
│   ├── package.spec.ts             # Package logic (32 tests)
│   ├── package-dependency.spec.ts  # Workspace dep resolution (10 tests)
│   ├── npm-cli-publisher.spec.ts   # NpmCliPublisher (21 tests)
│   ├── hapic-registry-client.spec.ts # HapicRegistryClient against a local HTTP server (5 tests)
│   ├── resolve-publisher.spec.ts   # Publisher resolution (5 tests)
│   ├── oidc-token-provider.spec.ts # OIDC flow (13 tests)
│   ├── chain-token-provider.spec.ts # Chain fallback (4 tests)
│   ├── token-provider.spec.ts      # Static/Env/Memory providers (6 tests)
│   ├── utils.spec.ts               # isObject/isError/parseJsonValues helpers (14 tests)
│   ├── workspace.spec.ts           # Workspace discovery (4 tests)
│   ├── npm-cli.spec.ts             # NodeNpmCli commands (11 tests)
│   ├── npm-cli-otp.spec.ts         # NodeNpmCli OTP and approval flow (16 tests)
│   ├── trust-helpers.spec.ts       # Repository, workflow, stub helpers (9 tests)
│   └── trust.spec.ts               # trust() orchestration (29 tests)
├── data/                           # Test fixture data
│   ├── package.json                # Mock monorepo root
│   └── packages/
│       ├── pkgA/package.json
│       ├── pkgB/package.json
│       └── pkgC/package.json
└── vitest.config.ts
```

## Test Fixtures

The `test/data/` directory contains a mock monorepo structure:

- **pkgA** — Depends on pkgB via `workspace:^` protocol
- **pkgB** — Standalone private package
- **pkgC** — Depends on pkgB via `workspace:~` and has a peer dependency on pkgA

These are used as reference, but most tests use `MemoryFileSystem` with virtual files instead.

## Testing Approach: Memory Adapters (No Mocks)

Tests use **injected memory/fake adapters** instead of `vi.mock`. This is a core architectural principle:

```typescript
import {
    MemoryFileSystem, MemoryPublisher,
    MemoryRegistryClient, MemoryTokenProvider, NoopLogger,
} from '../../src/core/index.ts';

const packages = await publish({
    cwd: '/project',
    fileSystem: new MemoryFileSystem({ '/project/package.json': '...' }),
    registryClient: new MemoryRegistryClient(),
    publisher: new MemoryPublisher(),
    tokenProvider: new MemoryTokenProvider('test-token'),
    logger: new NoopLogger(),
});
```

**Do NOT use `vi.mock`** — all external I/O is behind port interfaces with memory implementations.

### Available Memory Adapters

| Adapter                | What it fakes                     | Test utility                           |
|------------------------|-----------------------------------|----------------------------------------|
| `MemoryFileSystem`     | File reads, writes, glob          | Constructor accepts `Record<path, content>` |
| `MemoryRegistryClient` | Registry packument queries, dist-tag updates | Constructor accepts `Record<name, Packument>`, throws `RegistryError(404)` for missing packages; `.distTags` array records all `putDistTag` calls |
| `MemoryPublisher`      | Publish                           | `.published` array records all publish calls, returns `true` |
| `MemoryTokenProvider`  | Token resolution                  | Constructor accepts optional token string |
| `NoopLogger`           | Logging output                    | All methods are no-ops                  |

### Testing OIDC

`OidcTokenProvider` accepts a `fetchFn` constructor parameter for injecting a fake HTTP function:

```typescript
const { fetchFn, calls } = createFakeFetch([
    { ok: true, status: 200, body: { value: 'oidc-token' } },
    { ok: true, status: 201, body: { token: 'npm-token' } },
]);

const provider = new OidcTokenProvider({
    requestUrl: 'https://actions.github.com/oidc/token?v=1',
    requestToken: 'bearer',
    fetchFn,
});
```

## Coverage

Coverage reports are generated with `@vitest/coverage-v8`. Current coverage: 200 tests across 15 files.

Areas covered:
- Full publish pipeline (publish, skip, private, dryRun, workspace deps, invalid JSON)
- Package publishability, version checking, transient vs 404 registry errors
- Latest dist-tag correction (repoint on trailing prerelease, stable `latest` untouched, `fixLatest: false` opt-out, warn-and-continue on failure)
- Workspace protocol resolution (^, ~, *)
- OIDC token flow (fetch, exchange, cache, errors, audience, encoding)
- Token provider chain fallback
- Static, env, and memory token providers
- Tokenless publishing
- NpmCliPublisher (args, env, cwd, registry, access, .npmrc handling, version conflict detection, PublishError wrapping)
- Publisher resolution (npm CLI detection, fallback to libnpmpublish)
- Trusted publishing setup (`trust()` classification, staging, dry run, failures; `NodeNpmCli` OTP and approval handling) via `MemoryNpmCli`

## Writing New Tests

1. Place test files in `test/unit/` with the `.spec.ts` extension
2. Use memory adapters from `../../src/core/index.ts` — never `vi.mock`
3. For new ports: create a memory adapter in the corresponding `src/core/<domain>/` folder
4. For HTTP-dependent adapters: accept a `fetchFn` or `execFn` parameter for injectable fakes
5. Run `npm run test` to verify, then `npm run test:coverage` to check coverage
