/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import semver from 'semver';
import {
    NodeFileSystem,
    NodeNpmCli,
    NoopLogger,
} from '../core/index.ts';
import type {
    IFileSystem,
    INpmCli,
    Package,
} from '../core/index.ts';
import { REGISTRY_URL } from '../constants.ts';
import { isPackagePublishable } from '../package.ts';
import { isError } from '../utils/index.ts';
import { readWorkspace } from '../workspace.ts';
import type {
    TrustOptions,
    TrustReport,
    TrustResult,
} from '../types.ts';
import { TrustError } from './error.ts';
import { parseGitHubRepository } from './repository.ts';
import { createPlaceholderStub, resolveStubAccess } from './stub.ts';
import { detectWorkflows } from './workflow.ts';
import type { WorkflowFile } from './types.ts';

const MIN_NPM_VERSION = '11.15.0';
const STAGE_VERSION = '0.0.0-stage';
const EXPIRY_MS = 48 * 60 * 60 * 1000;

function defaultGitRemote(cwd: string): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile('git', ['remote', 'get-url', 'origin'], { cwd }, (error, stdout) => {
            resolve(error ? undefined : String(stdout).trim() || undefined);
        });
    });
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function messageOf(error: unknown): string {
    return isError(error) ? error.message : String(error);
}

async function readRootName(cwd: string, fileSystem: IFileSystem): Promise<string | undefined> {
    try {
        const raw = await fileSystem.readFile(path.posix.join(cwd, 'package.json'));

        return JSON.parse(raw).name;
    } catch {
        return undefined;
    }
}

function isNpmjsRegistry(registry: string): boolean {
    try {
        return new URL(registry).hostname === 'registry.npmjs.org';
    } catch {
        return false;
    }
}

async function checkNpm(npmCli: INpmCli, registry: string): Promise<void> {
    let version: string;

    try {
        version = await npmCli.version();
    } catch (e) {
        throw new TrustError(`npm >= ${MIN_NPM_VERSION} is required but npm could not be run (${messageOf(e)})`);
    }

    if (!semver.valid(version) || !semver.gte(version, MIN_NPM_VERSION)) {
        throw new TrustError(`npm >= ${MIN_NPM_VERSION} is required (found ${version})`);
    }

    try {
        await npmCli.whoami({ registry });
    } catch (e) {
        throw new TrustError(`Not logged in to ${registry} (${messageOf(e)}); run npm login`);
    }
}

function isPlaceholderOnly(versions: string[]): boolean {
    return versions.length === 1 && versions[0] === STAGE_VERSION;
}

type Plan = {
    pkg: Package;
    name: string;
    stage: boolean;
    skipped?: boolean;
};

export async function trust(options: TrustOptions = {}): Promise<TrustReport> {
    const cwd = options.cwd || process.cwd();
    const registry = options.registry || REGISTRY_URL;
    const rootPackage = options.rootPackage ?? true;
    const dryRun = options.dryRun ?? false;
    const fileSystem = options.fileSystem ?? new NodeFileSystem();
    const logger = options.logger ?? new NoopLogger();
    const onApproval = options.onApproval ?? ((req) => {
        const message = `Approve trust for ${req.packageName}: ${req.url}`;

        // Without a logger the URL would be invisible and approval impossible.
        if (options.logger) {
            logger.info(message);
        } else {
            process.stderr.write(`${message}\n`);
        }
    });
    const npmCli = options.npmCli ?? new NodeNpmCli({ cwd, onApproval });
    const gitRemoteFn = options.gitRemoteFn ?? defaultGitRemote;
    const sleep = options.sleep ?? defaultSleep;
    const now = options.now ?? (() => new Date());
    const timeoutMs = options.stageWaitTimeoutMs ?? 900_000;
    const waitIntervalMs = options.stageWaitIntervalMs ?? 10_000;
    const trustIntervalMs = options.trustIntervalMs ?? 2000;
    const requested = options.packages ?? [];

    // Preflight: everything that can throw happens before any npm write.
    if (!(timeoutMs >= 0) || !(waitIntervalMs > 0)) {
        throw new TrustError('stageWaitTimeoutMs must be >= 0 and stageWaitIntervalMs must be > 0');
    }

    if (!isNpmjsRegistry(registry)) {
        throw new TrustError('Trusted publishing setup supports only registry.npmjs.org');
    }

    await checkNpm(npmCli, registry);

    let repo = options.repository;

    if (!repo) {
        const remote = await gitRemoteFn(cwd);

        repo = remote ? parseGitHubRepository(remote) : undefined;
    }

    if (!repo) {
        throw new TrustError('Could not detect a GitHub repository, pass --repository <owner/repo>');
    }

    logger.info(`repository: ${repo}`);

    const packages = await readWorkspace({
        cwd,
        rootPackage,
        fileSystem,
    });

    let flow = options.workflow;

    if (!flow) {
        if (!fileSystem.readDirectory) {
            throw new TrustError('This file system cannot list directories, pass --workflow <file>');
        }

        const dir = path.posix.join(cwd, '.github', 'workflows');
        const files: WorkflowFile[] = [];

        for (const name of await fileSystem.readDirectory(dir)) {
            files.push({ name, content: await fileSystem.readFile(path.posix.join(dir, name)) });
        }

        const candidates = detectWorkflows(files, { rootPackageName: await readRootName(cwd, fileSystem) });

        if (candidates.length !== 1) {
            throw new TrustError(candidates.length === 0 ?
                'Could not detect a release workflow, pass --workflow <file>' :
                `Several workflows use monoship (${candidates.join(', ')}), pass --workflow <file>`);
        }

        flow = candidates[0] as string;
    }

    const repository: string = repo;
    const workflow: string = flow;

    logger.info(`workflow: ${workflow}`);

    const publishable = packages.filter((p) => isPackagePublishable(p));

    for (const name of requested) {
        const known = publishable.some((p) => p.content.name === name);

        if (!known) {
            throw new TrustError(`--package ${name} is not a publishable workspace package`);
        }
    }

    // Classify.
    const results: TrustResult[] = [];
    const planned: Plan[] = [];

    for (const pkg of publishable) {
        const { name } = pkg.content;
        const info = await npmCli.view(name, { registry });

        if (info === undefined) {
            logger.info(`${name}: missing, will stage and trust`);
            planned.push({
                pkg,
                name,
                stage: true,
            });
        } else if (requested.includes(name)) {
            logger.info(`${name}: exists, will trust`);
            planned.push({
                pkg,
                name,
                stage: false,
            });
        } else if (!info.publishedByOidc && !isPlaceholderOnly(info.versions)) {
            // Published with a token: trust is not in use yet. A config added since the last
            // release is invisible here, so this may add a harmless duplicate.
            logger.info(`${name}: published with a token, will trust`);
            planned.push({
                pkg,
                name,
                stage: false,
            });
        } else {
            const reason = info.publishedByOidc ?
                'already publishes via trusted publishing' :
                'placeholder exists (use --package to configure)';

            logger.info(`${name}: ${reason}, skipping`);
            results.push({
                name,
                action: 'skipped',
                reason,
            });
            planned.push({
                pkg,
                name,
                stage: false,
                skipped: true,
            });
        }
    }

    const order = publishable.map((p) => p.content.name);
    const sortResults = () => results.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));

    if (dryRun) {
        for (const plan of planned) {
            if (!plan.skipped) {
                results.push({ name: plan.name, action: plan.stage ? 'staged+trusted' : 'trusted' });
            }
        }

        return {
            repository,
            workflow,
            dryRun,
            results: sortResults(),
        };
    }

    const toTrust: Plan[] = [];

    // Stage all missing packages first, then wait for visibility.
    const staged: Plan[] = [];

    for (const plan of planned.filter((p) => p.stage)) {
        try {
            logger.info(`${plan.name}: staging placeholder`);
            await npmCli.stagePublish(createPlaceholderStub(plan.pkg.content), {
                registry,
                tag: 'placeholder',
                access: resolveStubAccess(plan.pkg.content),
            });
            staged.push(plan);
        } catch (e) {
            logger.warn(`${plan.name}: stage failed: ${messageOf(e)}`);
            results.push({
                name: plan.name,
                action: 'failed',
                reason: messageOf(e),
            });
        }
    }

    for (const plan of staged) {
        const deadline = now().getTime() + timeoutMs;
        let visible = false;

        logger.info(`${plan.name}: waiting for npm to validate the placeholder (this can take several minutes)`);

        for (;;) {
            try {
                if ((await npmCli.view(plan.name, { registry })) !== undefined) {
                    visible = true;

                    break;
                }
            } catch {
                // treated as not visible yet, the timeout reports the failure
            }

            const remaining = deadline - now().getTime();

            if (remaining <= 0) {
                break;
            }

            await sleep(Math.min(waitIntervalMs, remaining));
        }

        if (visible) {
            toTrust.push(plan);
        } else {
            const reason = `placeholder did not appear within ${Math.round(timeoutMs / 1000)}s`;

            logger.warn(`${plan.name}: ${reason}`);
            results.push({
                name: plan.name,
                action: 'failed',
                reason,
            });
        }
    }

    toTrust.push(...planned.filter((p) => !p.stage && !p.skipped));
    toTrust.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));

    let first = true;
    let firstTrustedAt: Date | undefined;

    for (const plan of toTrust) {
        if (!first) {
            await sleep(trustIntervalMs);
        }

        first = false;

        // npm starts the 48h window when the config is created, so take the time before the call.
        const startedAt = now();

        try {
            logger.info(`${plan.name}: configuring trust`);

            await npmCli.trustGithub(plan.name, {
                registry,
                repository,
                workflow,
                ...(options.environment ? { environment: options.environment } : {}),
            });

            firstTrustedAt ??= startedAt;
            logger.success(`${plan.name}: trusted`);
            results.push({
                name: plan.name,
                action: plan.stage ? 'staged+trusted' : 'trusted',
            });
        } catch (e) {
            logger.warn(`${plan.name}: trust failed: ${messageOf(e)}`);
            results.push({
                name: plan.name,
                action: plan.stage ? 'staged' : 'failed',
                reason: messageOf(e),
            });
        }
    }

    const report: TrustReport = {
        repository,
        workflow,
        dryRun,
        results: sortResults(),
    };

    if (firstTrustedAt) {
        report.expiresAt = new Date(firstTrustedAt.getTime() + EXPIRY_MS);
    }

    return report;
}
