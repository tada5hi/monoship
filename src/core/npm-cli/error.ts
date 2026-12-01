/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { BaseError } from '../error.ts';

export class NpmCliError extends BaseError {
    readonly detail?: Record<string, unknown>;

    // ----------------------------------------------------

    constructor(
        message: string,
        options: {
            code?: string; 
            detail?: Record<string, unknown>; 
            cause?: Error 
        } = {},
    ) {
        super(message, { code: options.code || 'ENPMCLI', statusCode: 500 });
        this.detail = options.detail;

        if (options.cause) {
            this.cause = options.cause;
        }
    }
}
