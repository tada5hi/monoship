/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
    afterEach,
    describe,
    expect,
    it,
} from 'vitest';
import { HapicRegistryClient } from '../../src/core/index.ts';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

let server: Server | undefined;

async function startRegistry(handler: Handler): Promise<string> {
    server = createServer(handler);
    await new Promise<void>((resolve) => {
        server!.listen(0, '127.0.0.1', resolve);
    });

    const { port } = server.address() as AddressInfo;

    return `http://127.0.0.1:${port}/`;
}

afterEach(async () => {
    if (!server) {
        return;
    }

    server.closeAllConnections();
    await new Promise((resolve) => {
        server!.close(resolve);
    });
    server = undefined;
});

describe('HapicRegistryClient', () => {
    it('returns the packument', async () => {
        const registry = await startRegistry((_req, res) => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ name: 'pkg', versions: {} }));
        });

        const client = new HapicRegistryClient({ timeout: 1000 });

        await expect(client.getPackument('pkg', { registry })).resolves.toEqual({ name: 'pkg', versions: {} });
    });

    it('keeps the registry status code', async () => {
        const registry = await startRegistry((_req, res) => {
            res.statusCode = 404;
            res.end();
        });

        const client = new HapicRegistryClient({ timeout: 1000 });

        await expect(client.getPackument('pkg', { registry })).rejects.toMatchObject({ statusCode: 404 });
    });

    it('fails a stalled packument request with 504', async () => {
        const registry = await startRegistry(() => {
            // never respond
        });

        const client = new HapicRegistryClient({ timeout: 50 });

        await expect(client.getPackument('pkg', { registry })).rejects.toMatchObject({
            statusCode: 504,
            code: 'E504',
            message: 'Registry request for pkg timed out after 50 ms',
        });
    });

    it('fails a stalled response body with 504', async () => {
        const registry = await startRegistry((_req, res) => {
            res.setHeader('content-type', 'application/json');
            res.write('{"name":');
            // never finish the body
        });

        const client = new HapicRegistryClient({ timeout: 50 });

        await expect(client.getPackument('pkg', { registry })).rejects.toMatchObject({ statusCode: 504 });
    });

    it('fails a stalled dist-tag write with 504', async () => {
        const registry = await startRegistry(() => {
            // never respond
        });

        const client = new HapicRegistryClient({ timeout: 50 });

        await expect(client.putDistTag('pkg', 'latest', '1.0.0', { registry })).rejects.toMatchObject({ statusCode: 504 });
    });
});
