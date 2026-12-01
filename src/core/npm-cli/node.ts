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
import { isError, isObject } from '../../utils/index.ts';
import type { ExecFn } from '../publisher/types.ts';
import { NpmCliError } from './error.ts';
import type {
    INpmCli,
    NpmApprovalRequest,
    NpmCommandOptions,
    NpmStagePublishOptions,
    NpmStageStub,
    NpmTrustGithubOptions,
    NpmTrustResult,
} from './types.ts';

const execFileAsync = promisify(execFile);

type NodeNpmCliOptions = {
    execFn?: ExecFn;
    tmpDirFn?: () => Promise<string>;
    writeFileFn?: (filePath: string, content: string) => Promise<void>;
    rmFn?: (dirPath: string) => Promise<void>;
    fetchFn?: (url: string) => Promise<{ status: number; json(): Promise<unknown> }>;
    onApproval?: (request: NpmApprovalRequest) => void | Promise<void>;
    promptOtp?: (message: string) => Promise<string | undefined>;
    sleep?: (ms: number) => Promise<void>;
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

function parseJson(text: unknown): unknown {
    if (typeof text !== 'string' || !text.trim()) {
        return undefined;
    }

    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function redact(text: string): string {
    return text.replace(/--otp=\S+/g, '--otp=***');
}

export class NodeNpmCli implements INpmCli {
    private readonly execFn: ExecFn;

    private readonly tmpDirFn: () => Promise<string>;

    private readonly writeFileFn: (filePath: string, content: string) => Promise<void>;

    private readonly rmFn: (dirPath: string) => Promise<void>;

    private readonly fetchFn: NonNullable<NodeNpmCliOptions['fetchFn']>;

    private readonly onApproval: NonNullable<NodeNpmCliOptions['onApproval']>;

    private readonly promptOtp: NonNullable<NodeNpmCliOptions['promptOtp']>;

    private readonly sleep: (ms: number) => Promise<void>;

    private readonly approvalTimeoutMs: number;

    private readonly pollIntervalMs: number;

    // ----------------------------------------------------

    constructor(options: NodeNpmCliOptions = {}) {
        this.execFn = options.execFn || execFileAsync;
        this.tmpDirFn = options.tmpDirFn || (() => mkdtemp(path.join(os.tmpdir(), 'monoship-stage-')));
        this.writeFileFn = options.writeFileFn || ((fp, content) => writeFile(fp, content, 'utf-8'));
        this.rmFn = options.rmFn || ((dp) => rm(dp, { recursive: true, force: true }));
        this.fetchFn = options.fetchFn || ((url) => fetch(url));
        this.onApproval = options.onApproval || (() => {});
        this.promptOtp = options.promptOtp || defaultPromptOtp;
        this.sleep = options.sleep || ((ms) => new Promise((resolve) => {
            setTimeout(resolve, ms);
        }));
        this.approvalTimeoutMs = options.approvalTimeoutMs ?? 300_000;
        this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    }

    // ----------------------------------------------------

    async version(): Promise<string> {
        const { stdout } = await this.run(['--version'], process.cwd());

        return stdout.trim();
    }

    async whoami(options: NpmCommandOptions): Promise<string> {
        const { stdout } = await this.run(['whoami', '--registry', options.registry], process.cwd());

        return stdout.trim();
    }

    async view(name: string, options: NpmCommandOptions): Promise<string[] | undefined> {
        try {
            const { stdout } = await this.run(
                ['view', name, 'versions', '--json', '--registry', options.registry],
                process.cwd(),
            );
            const parsed = parseJson(stdout);

            if (typeof parsed === 'string') {
                return [parsed];
            }

            if (Array.isArray(parsed)) {
                return parsed.filter((v): v is string => typeof v === 'string');
            }

            throw new NpmCliError(`Unexpected npm view output for ${name}`);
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

            await this.run([
                'stage', 
                'publish',
                '--tag', 
                options.tag,
                '--access', 
                options.access,
                '--json',
                '--registry', 
                options.registry,
            ], dir);
        } finally {
            await this.rmFn(dir);
        }
    }

    async trustGithub(name: string, options: NpmTrustGithubOptions): Promise<NpmTrustResult> {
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

        const { stdout } = await this.withOtp(name, args);
        const parsed = parseJson(stdout);

        if (isObject(parsed) && typeof parsed.id === 'string') {
            return { id: parsed.id };
        }

        return {};
    }

    // ----------------------------------------------------

    private async withOtp(name: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
        try {
            return await this.run(args, process.cwd());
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

            return this.run([...args, `--otp=${token}`], process.cwd());
        }
    }

    private async awaitApproval(name: string, doneUrl: string): Promise<string> {
        let elapsed = 0;

        while (true) {
            let response: Awaited<ReturnType<typeof this.fetchFn>>;

            try {
                response = await this.fetchFn(doneUrl);
            } catch (e: unknown) {
                const reason = isError(e) ? e.message : 'network error';

                throw new NpmCliError(`Approval failed for ${name} (${reason})`, { code: 'EOTP' });
            }

            if (response.status === 200) {
                const body = await response.json();

                if (isObject(body) && typeof body.token === 'string' && body.token) {
                    return body.token;
                }

                throw new NpmCliError(`Approval failed for ${name} (no token returned)`, { code: 'EOTP' });
            }

            if (response.status !== 202) {
                throw new NpmCliError(`Approval failed for ${name} (HTTP ${response.status})`, { code: 'EOTP' });
            }

            await this.sleep(this.pollIntervalMs);
            elapsed += this.pollIntervalMs;

            if (elapsed >= this.approvalTimeoutMs) {
                throw new NpmCliError(`Approval timed out for ${name}`, { code: 'EOTP' });
            }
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
            const parsed = parseJson(text);

            if (isObject(parsed) && isObject(parsed.error)) {
                const detail = parsed.error as Record<string, unknown>;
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
