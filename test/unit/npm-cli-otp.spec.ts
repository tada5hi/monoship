import { describe, expect, it } from 'vitest';
import { NodeNpmCli, NpmCliError } from '../../src/core/index.ts';

const REG = 'https://registry.npmjs.org';
const OPTS = {
    registry: REG,
    repository: 'o/r',
    workflow: 'w.yml',
};
const AUTH = 'https://www.npmjs.com/auth/cli/abc';
const DONE = 'https://registry.npmjs.org/-/v1/done?authId=abc';

function eotp(withUrls: boolean) {
    const error: Record<string, unknown> = { code: 'EOTP', summary: 'This operation requires a one-time password.' };

    if (withUrls) {
        error.authUrl = AUTH;
        error.doneUrl = DONE;
    }

    return { reject: { stdout: JSON.stringify({ error }) } };
}

function createExec(script: Array<{ stdout?: string } | { reject: unknown }>) {
    const calls: string[][] = [];
    const execFn = async (_command: string, args: string[]) => {
        calls.push(args);

        const step = script[calls.length - 1] || { stdout: '' };

        if ('reject' in step) {
            throw step.reject;
        }

        return { stdout: step.stdout ?? '', stderr: '' };
    };

    return { execFn, calls };
}

function createFetch(responses: Array<{ status: number; body?: unknown }>) {
    const urls: string[] = [];
    const fetchFn = async (url: string) => {
        urls.push(url);

        const r = responses[Math.min(urls.length - 1, responses.length - 1)] as { status: number; body?: unknown };

        return { status: r.status, json: async () => r.body };
    };

    return { fetchFn, urls };
}

function createSleep() {
    const slept: number[] = [];
    let clock = 0;

    return {
        slept,
        now: () => clock,
        advance: (ms: number) => {
            clock += ms;
        },
        sleep: async (ms: number) => {
            slept.push(ms);
            clock += ms;
        },
    };
}

describe('src/core/npm-cli/node otp relay', () => {
    it('should relay browser approval and retry with the token', async () => {
        const { execFn, calls } = createExec([eotp(true), { stdout: '{"id":"x1"}' }]);
        const { fetchFn, urls } = createFetch([
            { status: 202 },
            { status: 202 },
            { status: 200, body: { token: 't1' } },
        ]);
        const { sleep } = createSleep();
        const requests: unknown[] = [];
        const cli = new NodeNpmCli({
            execFn,
            fetchFn,
            sleep,
            onApproval: (r) => {
                requests.push(r);
            },
        });

        await cli.trustGithub('a', OPTS);
        expect(requests).toEqual([{
            packageName: 'a',
            action: 'trust',
            url: AUTH,
        }]);
        expect(urls).toEqual([DONE, DONE, DONE]);
        expect(calls).toHaveLength(2);
        expect(calls[1]?.at(-1)).toBe('--otp=t1');
        expect(calls[1]?.slice(0, -1)).toEqual(calls[0]);
    });

    it('should detect EOTP in a two-document stdout', async () => {
        const stdout = `{
  "package": "@tada5hi/monoship-trust-probe",
  "file": "release.yml",
  "repository": "tada5hi/monoship-trust-probe",
  "permissions": [
    "createPackage"
  ]
}
{
  "error": {
    "code": "EOTP",
    "summary": "This operation requires a one-time password.",
    "detail": "Open this URL ...",
    "authUrl": "${AUTH}",
    "doneUrl": "${DONE}"
  }
}
`;
        const { execFn, calls } = createExec([{ reject: { stdout } }, { stdout: '{"id":"x2"}' }]);
        const { fetchFn } = createFetch([{ status: 200, body: { token: 't2' } }]);
        const cli = new NodeNpmCli({
            execFn, 
            fetchFn, 
            sleep: createSleep().sleep, 
        });

        await cli.trustGithub('a', OPTS);
        expect(calls[1]?.at(-1)).toBe('--otp=t2');
    });

    it('should fail on unexpected approval status', async () => {
        const { execFn } = createExec([eotp(true)]);
        const { fetchFn } = createFetch([{ status: 500 }]);
        const cli = new NodeNpmCli({
            execFn,
            fetchFn,
            sleep: createSleep().sleep,
        });

        await expect(cli.trustGithub('a', OPTS)).rejects.toThrow(/Approval failed for a \(HTTP 500\)/);
    });

    it('should time out while approval stays pending', async () => {
        const { execFn } = createExec([eotp(true)]);
        const { fetchFn, urls } = createFetch([{ status: 202 }]);
        const {
            sleep, 
            slept, 
            now, 
        } = createSleep();
        const cli = new NodeNpmCli({
            execFn,
            fetchFn,
            sleep,
            now,
            approvalTimeoutMs: 6000,
            pollIntervalMs: 2000,
        });
        const err = await cli.trustGithub('a', OPTS).catch((e) => e);

        expect(err.code).toBe('EOTP');
        expect(err.message).toMatch(/Approval timed out for a/);
        expect(urls).toHaveLength(3);
        expect(slept).toEqual([2000, 2000, 2000]);
    });

    it('should count request time toward the approval timeout', async () => {
        const { execFn } = createExec([eotp(true)]);
        const {
            sleep, 
            slept, 
            now, 
            advance, 
        } = createSleep();
        let requests = 0;
        const cli = new NodeNpmCli({
            execFn,
            fetchFn: async () => {
                requests++;
                advance(3000);

                return { status: 202, json: async () => undefined };
            },
            sleep,
            now,
            approvalTimeoutMs: 6000,
            pollIntervalMs: 2000,
        });
        const err = await cli.trustGithub('a', OPTS).catch((e) => e);

        expect(err.message).toMatch(/Approval timed out for a/);
        expect(requests).toBe(2);
        expect(slept).toEqual([2000]);
    });

    it('should abort a request that never settles at the deadline', async () => {
        const { execFn } = createExec([eotp(true)]);
        const cli = new NodeNpmCli({
            execFn,
            fetchFn: (_url, init) => new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
            }),
            approvalTimeoutMs: 20,
        });
        const err = await cli.trustGithub('a', OPTS).catch((e) => e);

        expect(err.code).toBe('EOTP');
        expect(err.message).toMatch(/Approval timed out for a/);
    });

    it('should prompt for an otp without approval urls', async () => {
        const { execFn, calls } = createExec([eotp(false), { stdout: '' }]);
        const prompts: string[] = [];
        const cli = new NodeNpmCli({
            execFn,
            promptOtp: async (m) => {
                prompts.push(m);

                return '123456';
            },
        });

        await cli.trustGithub('a', OPTS);
        expect(prompts).toEqual(['One-time password for a: ']);
        expect(calls[1]?.at(-1)).toBe('--otp=123456');
    });

    it('should fail when no otp is provided', async () => {
        const { execFn, calls } = createExec([eotp(false)]);
        const cli = new NodeNpmCli({ execFn, promptOtp: async () => undefined });
        const err = await cli.trustGithub('a', OPTS).catch((e) => e);

        expect(err.code).toBe('EOTP');
        expect(err.message).toMatch(/rerun in an interactive terminal/);
        expect(calls).toHaveLength(1);
    });

    it('should propagate a second EOTP after the retry', async () => {
        const { execFn, calls } = createExec([eotp(false), eotp(false)]);
        const cli = new NodeNpmCli({ execFn, promptOtp: async () => '1' });
        const err = await cli.trustGithub('a', OPTS).catch((e) => e);

        expect(err).toBeInstanceOf(NpmCliError);
        expect(err.code).toBe('EOTP');
        expect(calls).toHaveLength(2);
    });
});

describe('src/core/npm-cli/node view', () => {
    it.each(['', 'not json', '{"a":1}'])('should throw ENPMCLI for unusable stdout %j', async (stdout) => {
        const cli = new NodeNpmCli({ execFn: async () => ({ stdout, stderr: '' }) });
        const err = await cli.view('x', { registry: REG }).catch((e) => e);

        expect(err).toBeInstanceOf(NpmCliError);
        expect(err.code).toBe('ENPMCLI');
    });
});

describe('src/core/npm-cli/node otp redaction', () => {
    const leaky = {
        reject: {
            message: 'Command failed: npm trust github a --otp=t1',
            cmd: 'npm trust github a --otp=t1',
            stderr: '',
            stdout: '',
        },
    };

    function expectClean(err: any) {
        expect(err.message).not.toContain('t1');
        expect(String(err.cause?.message ?? '')).not.toContain('t1');
        expect(JSON.stringify(err.cause?.cmd ?? '')).not.toContain('t1');
    }

    it('should not leak the approval token on retry failure', async () => {
        const { execFn } = createExec([eotp(true), leaky]);
        const { fetchFn } = createFetch([{ status: 200, body: { token: 't1' } }]);
        const err = await new NodeNpmCli({ execFn, fetchFn }).trustGithub('a', OPTS).catch((e) => e);

        expect(err).toBeInstanceOf(NpmCliError);
        expectClean(err);
    });

    it('should not leak the token through the json error detail', async () => {
        const jsonLeak = { reject: { stdout: JSON.stringify({ error: { code: 'E401', summary: 'Rejected --otp=t1' } }) } };
        const { execFn } = createExec([eotp(true), jsonLeak]);
        const { fetchFn } = createFetch([{ status: 200, body: { token: 't1' } }]);
        const err = await new NodeNpmCli({ execFn, fetchFn }).trustGithub('a', OPTS).catch((e) => e);

        expect(err.code).toBe('E401');
        expectClean(err);
        expect(JSON.stringify(err.detail)).not.toContain('t1');
    });

    it('should not leak a prompted otp on retry failure', async () => {
        const { execFn } = createExec([eotp(false), leaky]);
        const err = await new NodeNpmCli({ execFn, promptOtp: async () => 't1' }).trustGithub('a', OPTS).catch((e) => e);

        expect(err).toBeInstanceOf(NpmCliError);
        expectClean(err);
    });

    it('should wrap fetch errors during approval polling', async () => {
        const { execFn } = createExec([eotp(true)]);
        const fetchFn = async () => {
            throw new Error('ECONNRESET');
        };
        const err = await new NodeNpmCli({ execFn, fetchFn }).trustGithub('a', OPTS).catch((e) => e);

        expect(err.code).toBe('EOTP');
        expect(err.message).toBe('Approval failed for a (ECONNRESET)');
    });
});
