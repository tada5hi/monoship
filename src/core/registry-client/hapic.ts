/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import hapic, { isClientError, isClientErrorDueTimeout } from 'hapic';
import { REGISTRY_TIMEOUT, REGISTRY_URL } from '../../constants.ts';
import { RegistryError } from './error.ts';
import type { HapicRegistryClientOptions, IRegistryClient, Packument } from './types.ts';

export class HapicRegistryClient implements IRegistryClient {
    private readonly timeout: number;

    // ----------------------------------------------------

    constructor(options: HapicRegistryClientOptions = {}) {
        this.timeout = options.timeout ?? REGISTRY_TIMEOUT;
    }

    // ----------------------------------------------------

    async getPackument(
        name: string,
        options: { registry: string; token?: string },
    ): Promise<Packument> {
        const headers: Record<string, any> = { ACCEPT: 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*' };

        if (options.token) {
            headers.AUTHORIZATION = `Bearer ${options.token}`;
        }

        try {
            const response = await hapic.get(
                new URL(this.encodeName(name), options.registry || REGISTRY_URL).href,
                { headers, timeout: this.timeout },
            );

            return response.data;
        } catch (e) {
            throw this.toRegistryError(e, name);
        }
    }

    async putDistTag(
        name: string,
        tag: string,
        version: string,
        options: { registry: string; token?: string },
    ): Promise<void> {
        const path = `-/package/${this.encodeName(name)}/dist-tags/${encodeURIComponent(tag)}`;

        // The npm registry expects the version as a JSON encoded string body.
        const headers: Record<string, any> = { 'CONTENT-TYPE': 'application/json' };

        if (options.token) {
            headers.AUTHORIZATION = `Bearer ${options.token}`;
        }

        try {
            await hapic.put(
                new URL(path, options.registry || REGISTRY_URL).href,
                JSON.stringify(version),
                { headers, timeout: this.timeout },
            );
        } catch (e) {
            throw this.toRegistryError(e, name);
        }
    }

    // ----------------------------------------------------

    private encodeName(name: string): string {
        return encodeURIComponent(name)
            .replace(/^%40/, '@');
    }

    private toRegistryError(e: unknown, name: string): RegistryError {
        if (isClientErrorDueTimeout(e)) {
            return new RegistryError(
                `Registry request for ${name} timed out after ${this.timeout} ms`,
                504,
            );
        }

        if (isClientError(e)) {
            return new RegistryError(e.message, e.statusCode || 500);
        }

        return new RegistryError(`Registry request failed for ${name}`, 500);
    }
}
