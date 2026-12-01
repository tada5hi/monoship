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
import { promisify } from 'node:util';
import { isError, isObject } from '../../utils/index.ts';
import type { ExecFn } from '../publisher/types.ts';
import { NpmCliError } from './error.ts';
import type {
    INpmCli,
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
};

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

export class NodeNpmCli implements INpmCli {
    private readonly execFn: ExecFn;

    private readonly tmpDirFn: () => Promise<string>;

    private readonly writeFileFn: (filePath: string, content: string) => Promise<void>;

    private readonly rmFn: (dirPath: string) => Promise<void>;

    // ----------------------------------------------------

    constructor(options: NodeNpmCliOptions = {}) {
        this.execFn = options.execFn || execFileAsync;
        this.tmpDirFn = options.tmpDirFn || (() => mkdtemp(path.join(os.tmpdir(), 'monoship-stage-')));
        this.writeFileFn = options.writeFileFn || ((fp, content) => writeFile(fp, content, 'utf-8'));
        this.rmFn = options.rmFn || ((dp) => rm(dp, { recursive: true, force: true }));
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

            return [];
        } catch (e: unknown) {
            if (e instanceof NpmCliError && e.code === 'E404') {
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

        const { stdout } = await this.run(args, process.cwd());
        const parsed = parseJson(stdout);

        if (isObject(parsed) && typeof parsed.id === 'string') {
            return { id: parsed.id };
        }

        return {};
    }

    // ----------------------------------------------------

    private async run(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
        try {
            return await this.execFn('npm', args, { cwd, env: { ...process.env } });
        } catch (e: unknown) {
            throw this.toError(e);
        }
    }

    private toError(e: unknown): NpmCliError {
        const cause = isError(e) ? e : undefined;
        const stdout = isObject(e) && typeof e.stdout === 'string' ? e.stdout : '';
        const stderr = isObject(e) && typeof e.stderr === 'string' ? e.stderr : '';

        for (const text of [stdout, stderr]) {
            const parsed = parseJson(text);

            if (isObject(parsed) && isObject(parsed.error)) {
                const detail = parsed.error as Record<string, unknown>;
                const code = typeof detail.code === 'string' ? detail.code : undefined;
                const summary = typeof detail.summary === 'string' ? detail.summary : undefined;

                return new NpmCliError(
                    summary || cause?.message || 'npm command failed',
                    {
                        code, 
                        detail, 
                        cause, 
                    },
                );
            }
        }

        return new NpmCliError(
            stderr.trim() || cause?.message || 'npm command failed',
            { cause },
        );
    }
}
