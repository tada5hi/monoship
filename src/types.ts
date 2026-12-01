/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import type {
    IFileSystem,
    ILogger,
    INpmCli,
    IPackagePublisher,
    IRegistryClient,
    ITokenProvider,
    NpmApprovalRequest,
} from './core/index.ts';

export type PublishOptions = {
    cwd?: string,
    rootPackage?: boolean,
    registry?: string,
    token?: string,
    tag?: string,
    fixLatest?: boolean,
    dryRun?: boolean,

    fileSystem?: IFileSystem,
    registryClient?: IRegistryClient,
    publisher?: IPackagePublisher,
    tokenProvider?: ITokenProvider,
    logger?: ILogger,
};

export type ReadWorkspaceOptions = {
    cwd: string;
    rootPackage: boolean;
    fileSystem: IFileSystem;
};

export type TrustOptions = {
    cwd?: string;
    registry?: string;
    rootPackage?: boolean;
    repository?: string;
    workflow?: string;
    environment?: string;
    packages?: string[];
    dryRun?: boolean;

    fileSystem?: IFileSystem;
    npmCli?: INpmCli;
    logger?: ILogger;
    /** Called with the browser URL when npm asks for 2FA approval; defaults to the logger, or stderr without one. */
    onApproval?: (request: NpmApprovalRequest) => void | Promise<void>;
    gitRemoteFn?: (cwd: string) => Promise<string | undefined>;
    sleep?: (ms: number) => Promise<void>;
    now?: () => Date;
    stageWaitTimeoutMs?: number;
    stageWaitIntervalMs?: number;
    trustIntervalMs?: number;
};

export type TrustAction = 'staged+trusted' | 'trusted' | 'staged' | 'skipped' | 'failed';

export type TrustResult = {
    name: string;
    action: TrustAction;
    reason?: string;
};

export type TrustReport = {
    repository: string;
    workflow: string;
    dryRun: boolean;
    results: TrustResult[];
    expiresAt?: Date;
};
