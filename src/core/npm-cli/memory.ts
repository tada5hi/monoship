/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { NpmCliError } from './error.ts';
import type {
    INpmCli,
    NpmCommandOptions,
    NpmStagePublishOptions,
    NpmStageStub,
    NpmTrustGithubOptions,
    NpmTrustResult,
} from './types.ts';

type MemoryNpmCliOptions = {
    npmVersion?: string;
    user?: string | undefined;
    packages?: Record<string, string[]>;
    failures?: {
        stagePublish?: Record<string, Error>;
        trustGithub?: Record<string, Error>;
        /** Makes `view` throw for a package once it has been staged. */
        viewAfterStage?: Record<string, Error>;
    };
    trustIds?: Record<string, string>;
    /** Views that still answer `undefined` after a stage (`Infinity` for never visible). */
    stageVisibleAfterViews?: number;
};

export class MemoryNpmCli implements INpmCli {
    public calls: Array<{
        method: keyof INpmCli;
        name?: string;
        options?: unknown;
        stub?: NpmStageStub;
    }>;

    private readonly npmVersion: string;

    private readonly user: string | undefined;

    private readonly packages: Record<string, string[]>;

    private readonly failures: NonNullable<MemoryNpmCliOptions['failures']>;

    private readonly trustIds: Record<string, string>;

    private readonly stageVisibleAfterViews: number;

    private readonly hiddenViews: Record<string, number>;

    // ----------------------------------------------------

    constructor(options: MemoryNpmCliOptions = {}) {
        this.calls = [];
        this.npmVersion = options.npmVersion ?? '11.20.0';
        this.user = 'user' in options ? options.user : 'tester';
        this.packages = { ...options.packages };
        this.failures = options.failures || {};
        this.trustIds = options.trustIds || {};
        this.stageVisibleAfterViews = options.stageVisibleAfterViews ?? 0;
        this.hiddenViews = {};
    }

    // ----------------------------------------------------

    async version(): Promise<string> {
        this.calls.push({ method: 'version' });

        return this.npmVersion;
    }

    async whoami(options: NpmCommandOptions): Promise<string> {
        this.calls.push({ method: 'whoami', options });

        if (this.user === undefined) {
            throw new NpmCliError('Not logged in', { code: 'ENEEDAUTH' });
        }

        return this.user;
    }

    async view(name: string, options: NpmCommandOptions): Promise<string[] | undefined> {
        this.calls.push({
            method: 'view',
            name,
            options,
        });

        const viewFailure = this.failures.viewAfterStage?.[name];

        if (viewFailure && this.hiddenViews[name] !== undefined) {
            throw viewFailure;
        }

        const hidden = this.hiddenViews[name];

        if (hidden !== undefined && hidden > 0) {
            this.hiddenViews[name] = hidden - 1;

            return undefined;
        }

        return this.packages[name];
    }

    async stagePublish(stub: NpmStageStub, options: NpmStagePublishOptions): Promise<void> {
        const { name } = stub.manifest;

        this.calls.push({
            method: 'stagePublish',
            name,
            options,
            stub,
        });

        const failure = this.failures.stagePublish?.[name];

        if (failure) {
            throw failure;
        }

        this.packages[name] = ['0.0.0-stage'];
        this.hiddenViews[name] = this.stageVisibleAfterViews;
    }

    async trustGithub(name: string, options: NpmTrustGithubOptions): Promise<NpmTrustResult> {
        this.calls.push({
            method: 'trustGithub',
            name,
            options,
        });

        const failure = this.failures.trustGithub?.[name];

        if (failure) {
            throw failure;
        }

        const id = this.trustIds[name];

        return id ? { id } : {};
    }
}
