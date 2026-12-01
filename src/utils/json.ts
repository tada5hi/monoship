/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

/**
 * Split text into its sequence of top-level JSON values.
 * Handles concatenated documents such as `{...}\n{...}`; segments that fail to parse are skipped.
 */
export function parseJsonValues(text: unknown): unknown[] {
    if (typeof text !== 'string') {
        return [];
    }

    const values: unknown[] = [];
    let depth = 0;
    let inString = false;
    let escaped = false;
    let start = -1;

    const push = (segment: string) => {
        try {
            values.push(JSON.parse(segment));
        } catch {
            // skip invalid segments
        }
    };

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];

        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inString = false;

                if (depth === 0) {
                    push(text.slice(start, i + 1));
                    start = -1;
                }
            }
        } else if (ch === '"') {
            inString = true;

            if (depth === 0) {
                start = i;
            }
        } else if (ch === '{' || ch === '[') {
            if (depth === 0) {
                start = i;
            }

            depth++;
        } else if ((ch === '}' || ch === ']') && depth > 0) {
            depth--;

            if (depth === 0) {
                push(text.slice(start, i + 1));
                start = -1;
            }
        }
    }

    return values;
}
