/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { isError, isObject, parseJsonValues } from '../../utils/index.ts';
import type { ExecFn } from '../publisher/types.ts';
import { NpmCliError } from './error.ts';
import type {
    INpmCli,
    NpmApprovalRequest,
    NpmCommandOptions,
    NpmPackageInfo,
    NpmStagePublishOptions,
    NpmStageStub,
    NpmTrustGithubOptions,
} from './types.ts';

const execFileAsync = promisify(execFile);

type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

type NodeNpmCliOptions = {
    /** Directory npm runs in, so the project .npmrc applies to every command. */
    cwd?: string;
    execFn?: ExecFn;
    tmpDirFn?: () => Promise<string>;
    writeFileFn?: (filePath: string, content: string) => Promise<void>;
    rmFn?: (dirPath: string) => Promise<void>;
    fetchFn?: FetchFn;
    onApproval?: (request: NpmApprovalRequest) => void | Promise<void>;
    promptOtp?: (message: string) => Promise<string | undefined>;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    approvalTimeoutMs?: number;
    pollIntervalMs?: number;
};

async function defaultPromptOtp(message: string): Promise<string | undefined> {
    if (!process.stdin.isTTY) {
        return undefined;
    }

    const rl = createInterface({ input: process.stdin, output: process.stderr });

    try {
        return (await rl.question(message)).trim() || undefined;
    } finally {
        rl.close();
    }
}

function redact(text: string): string {
    return text.replace(/--otp=\S+/g, '--otp=***');
}

function redactValues(detail: Record<string, unknown>): Record<string, unknown> {
    const copy: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(detail)) {
        copy[key] = typeof value === 'string' ? redact(value) : value;
    }

    return copy;
}

export class NodeNpmCli implements INpmCli {
    private readonly cwd: string;

    private readonly execFn: ExecFn;

    private readonly tmpDirFn: () => Promise<string>;

    private readonly writeFileFn: (filePath: string, content: string) => Promise<void>;

    private readonly rmFn: (dirPath: string) => Promise<void>;

    private readonly fetchFn: FetchFn;

    private readonly onApproval: NonNullable<NodeNpmCliOptions['onApproval']>;

    private readonly promptOtp: NonNullable<NodeNpmCliOptions['promptOtp']>;

    private readonly sleep: (ms: number) => Promise<void>;

    private readonly now: () => number;

    private readonly approvalTimeoutMs: number;

    private readonly pollIntervalMs: number;

    // ----------------------------------------------------

    constructor(options: NodeNpmCliOptions = {}) {
        this.cwd = options.cwd || process.cwd();
        this.execFn = options.execFn || execFileAsync;
        this.tmpDirFn = options.tmpDirFn || (() => mkdtemp(path.join(os.tmpdir(), 'monoship-stage-')));
        this.writeFileFn = options.writeFileFn || ((fp, content) => writeFile(fp, content, 'utf-8'));
        this.rmFn = options.rmFn || ((dp) => rm(dp, { recursive: true, force: true }));
        this.fetchFn = options.fetchFn || ((url, init) => fetch(url, init));
        this.onApproval = options.onApproval || (() => {});
        this.promptOtp = options.promptOtp || defaultPromptOtp;
        this.sleep = options.sleep || ((ms) => new Promise((resolve) => {
            setTimeout(resolve, ms);
        }));
        this.now = options.now || Date.now;
        this.approvalTimeoutMs = options.approvalTimeoutMs ?? 300_000;
        this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    }

    // ----------------------------------------------------

    async version(): Promise<string> {
        const { stdout } = await this.run(['--version'], this.cwd);

        return stdout.trim();
    }

    async whoami(options: NpmCommandOptions): Promise<string> {
        const { stdout } = await this.run(['whoami', '--registry', options.registry], this.cwd);

        return stdout.trim();
    }

    async view(name: string, options: NpmCommandOptions): Promise<NpmPackageInfo | undefined> {
        try {
            const { stdout } = await this.run(
                // Pin to latest: an unqualified spec follows a configured `tag` (e.g. next).
                ['view', `${name}@latest`, 'versions', '_npmUser', '--json', '--registry', options.registry],
                this.cwd,
            );
            let parsed = parseJsonValues(stdout).at(-1);

            // npm prints only the versions value when the latest version has no `_npmUser`.
            if (typeof parsed === 'string' || Array.isArray(parsed)) {
                parsed = { versions: parsed };
            }

            if (!isObject(parsed)) {
                throw new NpmCliError(`Unexpected npm view output for ${name}`);
            }

            const { versions, _npmUser: npmUser } = parsed;

            if (typeof versions !== 'string' && !Array.isArray(versions)) {
                throw new NpmCliError(`Unexpected npm view output for ${name}`);
            }

            return {
                versions: typeof versions === 'string' ?
                    [versions] :
                    versions.filter((v): v is string => typeof v === 'string'),
                // OIDC publishes are attributed to e.g. "GitHub Actions <npm-oidc-no-reply@github.com>".
                publishedByOidc: typeof npmUser === 'string' && npmUser.includes('npm-oidc-no-reply@'),
            };
        } catch (e: unknown) {
            if (isObject(e) && e.code === 'E404') {
                return undefined;
            }

            throw e;
        }
    }

    async stagePublish(stub: NpmStageStub, options: NpmStagePublishOptions): Promise<void> {
        const dir = await this.tmpDirFn();

        try {
            await this.writeFileFn(path.join(dir, 'package.json'), `${JSON.stringify(stub.manifest, null, 2)}\n`);
            await this.writeFileFn(path.join(dir, 'README.md'), stub.readme);

            // Run from the project so its .npmrc applies; the stub dir is the package spec.
            await this.run([
                'stage',
                'publish',
                dir,
                '--tag',
                options.tag,
                '--access',
                options.access,
                '--json',
                '--registry',
                options.registry,
            ], this.cwd);
        } finally {
            await this.rmFn(dir);
        }
    }

    async trustGithub(name: string, options: NpmTrustGithubOptions): Promise<void> {
        const args = [
            'trust',
            'github',
            name,
            '--repository',
            options.repository,
            '--file',
            options.workflow,
        ];

        if (options.environment) {
            args.push('--environment', options.environment);
        }

        args.push('--allow-publish', '--yes', '--json', '--registry', options.registry);

        await this.withOtp(name, args);
    }

    // ----------------------------------------------------

    private async withOtp(name: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
        try {
            return await this.run(args, this.cwd);
        } catch (e: unknown) {
            if (!isObject(e) || e.code !== 'EOTP') {
                throw e;
            }

            const detail = isObject(e.detail) ? e.detail : {};
            let token: string | undefined;

            if (typeof detail.authUrl === 'string' && typeof detail.doneUrl === 'string') {
                await this.onApproval({
                    packageName: name,
                    action: 'trust',
                    url: detail.authUrl,
                });
                token = await this.awaitApproval(name, detail.doneUrl);
            } else {
                token = await this.promptOtp(`One-time password for ${name}: `);
            }

            if (!token) {
                throw new NpmCliError(
                    `2FA required for ${name}; rerun in an interactive terminal`,
                    { code: 'EOTP' },
                );
            }

            return this.run([...args, `--otp=${token}`], this.cwd);
        }
    }

    private async awaitApproval(name: string, doneUrl: string): Promise<string> {
        const deadline = this.now() + this.approvalTimeoutMs;
        const timedOut = () => new NpmCliError(`Approval timed out for ${name}`, { code: 'EOTP' });

        while (true) {
            const remaining = deadline - this.now();

            if (remaining <= 0) {
                throw timedOut();
            }

            let response: Awaited<ReturnType<FetchFn>>;
            let body: unknown;

            try {
                // The signal also bounds the body read below.
                response = await this.fetchFn(doneUrl, { signal: AbortSignal.timeout(remaining) });
                body = response.status === 200 ? await response.json() : undefined;
            } catch (e: unknown) {
                if (this.now() >= deadline || (isObject(e) && e.name === 'TimeoutError')) {
                    throw timedOut();
                }

                const reason = isError(e) ? e.message : 'network error';

                throw new NpmCliError(`Approval failed for ${name} (${reason})`, { code: 'EOTP' });
            }

            if (response.status === 200) {
                if (isObject(body) && typeof body.token === 'string' && body.token) {
                    return body.token;
                }

                throw new NpmCliError(`Approval failed for ${name} (no token returned)`, { code: 'EOTP' });
            }

            if (response.status !== 202) {
                throw new NpmCliError(`Approval failed for ${name} (HTTP ${response.status})`, { code: 'EOTP' });
            }

            const left = deadline - this.now();

            if (left <= 0) {
                throw timedOut();
            }

            await this.sleep(Math.min(this.pollIntervalMs, left));
        }
    }

    private async run(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
        try {
            return await this.execFn('npm', args, { cwd, env: { ...process.env } });
        } catch (e: unknown) {
            throw this.toError(e);
        }
    }

    private toError(e: unknown): NpmCliError {
        const cause = isError(e) ? new Error(redact(e.message)) : undefined;
        const stdout = isObject(e) && typeof e.stdout === 'string' ? e.stdout : '';
        const stderr = isObject(e) && typeof e.stderr === 'string' ? e.stderr : '';

        for (const text of [stdout, stderr]) {
            const withError = parseJsonValues(text)
                .filter((v): v is Record<string, unknown> => isObject(v) && isObject(v.error))
                .at(-1);

            if (withError) {
                const detail = redactValues(withError.error as Record<string, unknown>);
                const code = typeof detail.code === 'string' ? detail.code : undefined;
                const summary = typeof detail.summary === 'string' ? detail.summary : undefined;

                return new NpmCliError(
                    summary ? redact(summary) : cause?.message || 'npm command failed',
                    {
                        code,
                        detail,
                        cause,
                    },
                );
            }
        }

        return new NpmCliError(
            redact(stderr.trim()) || cause?.message || 'npm command failed',
            { cause },
        );
    }
}
