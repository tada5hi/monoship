/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

const PATTERNS = [
    /^(?:git\+)?https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/,
    /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/,
    /^(?:git\+)?ssh:\/\/git@github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/,
];

export function parseGitHubRepository(remoteUrl: string): string | undefined {
    const value = remoteUrl.trim();

    for (const pattern of PATTERNS) {
        const match = pattern.exec(value);

        if (match) {
            return `${match[1]}/${match[2]}`;
        }
    }

    return undefined;
}
