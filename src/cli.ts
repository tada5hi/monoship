#!/usr/bin/env node

/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { spawn } from 'node:child_process';
import { cac } from 'cac';
import {
    ChainTokenProvider,
    ConsolaLogger,
    EnvTokenProvider,
    HapicRegistryClient,
    MemoryTokenProvider,
    NodeFileSystem,
    NodeNpmCli,
    OidcTokenProvider,
    resolvePublisher,
} from './core/index.ts';
import type { ITokenProvider } from './core/index.ts';
import { publish } from './module.ts';
import { TrustError, trust } from './trust/index.ts';
import { isError } from './utils/index.ts';

function isValidUrl(input: string): boolean {
    try {
        const parsed = new URL(input);

        return !!parsed.protocol;
    } catch {
        return false;
    }
}

function resolveTokenProvider(token?: string): ITokenProvider {
    if (token && token.length > 0) {
        return new MemoryTokenProvider(token);
    }

    const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
    const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;

    if (requestUrl && requestToken) {
        return new ChainTokenProvider([
            new OidcTokenProvider({ requestUrl, requestToken }),
            new EnvTokenProvider(),
        ]);
    }

    return new EnvTokenProvider();
}

function openBrowser(url: string): void {
    let command = 'xdg-open';
    let args = [url];

    if (process.platform === 'darwin') {
        command = 'open';
    } else if (process.platform === 'win32') {
        command = 'cmd';
        args = ['/c', 'start', '""', url];
    }

    try {
        const child = spawn(command, args, { detached: true, stdio: 'ignore' });

        child.on('error', () => {});
        child.unref();
    } catch {
        // ignore, the URL is logged anyway
    }
}

function toArray(value: string | string[] | undefined): string[] {
    if (value === undefined) {
        return [];
    }

    return Array.isArray(value) ? value.map(String) : [String(value)];
}

const logger = new ConsolaLogger();

const cli = cac();

cli
    .command('', 'Publish workspace packages')
    .option('--token <token>', 'Token for registry', { default: process.env.NODE_AUTH_TOKEN })
    .option('--registry <registry>', 'Registry url', { default: 'https://registry.npmjs.org/' })
    .option('--root <root>', 'Root directory', { default: process.cwd() })
    .option('--rootPackage', 'Also consider the root package for publishing')
    .option('--tag <tag>', 'Dist-tag to publish under (overrides auto-detected prerelease tag)')
    .option('--no-fixLatest', 'Do not repoint the latest dist-tag when it trails behind an older prerelease')
    .option('--dryRun', 'Show what would be published without actually publishing')
    .action(async (options: {
        token: string,
        registry: string,
        root: string,
        rootPackage?: boolean,
        tag?: string,
        fixLatest?: boolean,
        dryRun?: boolean
    }) => {
        try {
            if (!isValidUrl(options.registry)) {
                logger.error(`Invalid registry URL: ${options.registry}`);
                process.exit(2);
            }

            const tokenProvider = resolveTokenProvider(options.token);

            if (options.token) {
                process.env.NODE_AUTH_TOKEN = options.token;
            }

            const publisher = await resolvePublisher();

            const packages = await publish({
                registry: options.registry,
                cwd: options.root,
                rootPackage: options.rootPackage ?? true,
                tag: options.tag,
                fixLatest: options.fixLatest ?? true,
                dryRun: options.dryRun,
                fileSystem: new NodeFileSystem(),
                registryClient: new HapicRegistryClient(),
                publisher,
                tokenProvider,
                logger,
            });

            if (packages.length === 0) {
                logger.info('No packages need to be published.');
            } else if (options.dryRun) {
                logger.info('Dry run — the following packages would be published:');

                for (const pkg of packages) {
                    logger.info(`  ${pkg.content.name}@${pkg.content.version} → ${options.registry}`);
                }
            } else {
                for (const pkg of packages) {
                    logger.success(`Published ${pkg.content.name}@${pkg.content.version}`);
                }

                logger.info(`Published ${packages.length} package(s).`);
            }

            process.exit(0);
        } catch (e) {
            if (isError(e)) {
                logger.error(e.message);

                if (process.env.DEBUG) {
                    logger.error(e.stack || '');
                }
            } else {
                logger.error('An unknown error occurred.');
            }

            process.exit(1);
        }
    });

cli
    .command('trust', 'Stage placeholders and configure trusted publishing for workspace packages')
    .option('--registry <registry>', 'Registry url', { default: 'https://registry.npmjs.org/' })
    .option('--root <root>', 'Root directory', { default: process.cwd() })
    .option('--rootPackage', 'Also consider the root package')
    .option('--repository <repository>', 'GitHub repository (owner/repo), detected from the git remote by default')
    .option('--workflow <workflow>', 'Release workflow file name, detected by default')
    .option('--environment <environment>', 'GitHub environment name')
    .option('--package <name>', 'Configure trust for this existing package (repeatable)')
    .option('--dryRun', 'Show what would be done without changing anything')
    .action(async (options: {
        registry: string,
        root: string,
        rootPackage?: boolean,
        repository?: string,
        workflow?: string,
        environment?: string,
        package?: string | string[],
        dryRun?: boolean
    }) => {
        try {
            if (!isValidUrl(options.registry)) {
                logger.error(`Invalid registry URL: ${options.registry}`);
                process.exit(2);
            }

            const report = await trust({
                registry: options.registry,
                cwd: options.root,
                rootPackage: options.rootPackage ?? true,
                repository: options.repository,
                workflow: options.workflow,
                environment: options.environment,
                packages: toArray(options.package),
                dryRun: options.dryRun,
                npmCli: new NodeNpmCli({
                    onApproval: (req) => {
                        logger.info(`Approve trust for ${req.packageName}: ${req.url}`);
                        openBrowser(req.url);
                    },
                }),
                logger,
            });

            logger.info(`repository: ${report.repository}`);
            logger.info(`workflow: ${report.workflow}`);

            let failed = false;

            for (const result of report.results) {
                const reason = result.reason ? `: ${result.reason}` : '';

                if (report.dryRun) {
                    if (result.action === 'skipped') {
                        logger.info(`${result.name}: skipped${reason}`);
                    } else if (result.action === 'staged+trusted') {
                        logger.info(`${result.name}: would stage and trust`);
                    } else {
                        logger.info(`${result.name}: would trust`);
                    }
                } else if (result.action === 'trusted' || result.action === 'staged+trusted') {
                    logger.success(`${result.name}: ${result.action}`);
                } else if (result.action === 'skipped') {
                    logger.info(`${result.name}: skipped${reason}`);
                } else {
                    failed = true;
                    logger.error(`${result.name}: ${result.action}${reason}`);
                }
            }

            if (report.expiresAt) {
                logger.warn(`New trust configs expire unless a release publishes within 48h (by ${report.expiresAt.toLocaleString()}).`);
            }

            process.exit(failed ? 1 : 0);
        } catch (e) {
            if (e instanceof TrustError || isError(e)) {
                logger.error(e.message);

                if (process.env.DEBUG) {
                    logger.error(e.stack || '');
                }
            } else {
                logger.error('An unknown error occurred.');
            }

            process.exit(1);
        }
    });

cli.help();

cli.parse();
