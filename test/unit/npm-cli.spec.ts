import { describe, expect, it } from 'vitest';
import {
    MemoryNpmCli,
    NodeNpmCli,
    NpmCliError,
} from '../../src/core/index.ts';

type Call = {
    command: string;
    args: string[];
    options: { cwd: string; env: Record<string, string | undefined> }
};

function createExec(result: { stdout?: string; stderr?: string } | { reject: unknown } = { stdout: '' }) {
    const calls: Call[] = [];
    const execFn = async (command: string, args: string[], options: Call['options']) => {
        calls.push({
            command,
            args,
            options,
        });

        if ('reject' in result) {
            throw result.reject;
        }

        return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    };

    return { execFn, calls };
}

const REG = 'https://registry.npmjs.org';

describe('src/core/npm-cli/node', () => {
    it('should run npm --version', async () => {
        const { execFn, calls } = createExec({ stdout: '11.20.0\n' });

        expect(await new NodeNpmCli({ execFn }).version()).toBe('11.20.0');
        expect(calls[0]?.command).toBe('npm');
        expect(calls[0]?.args).toEqual(['--version']);
    });

    it('should run npm whoami', async () => {
        const { execFn, calls } = createExec({ stdout: 'me\n' });

        expect(await new NodeNpmCli({ execFn }).whoami({ registry: REG })).toBe('me');
        expect(calls[0]?.args).toEqual(['whoami', '--registry', REG]);
    });

    it('should view versions as array or bare string with the publisher', async () => {
        const a = createExec({ stdout: JSON.stringify({ versions: ['1.0.0', '1.1.0'], _npmUser: 'me <me@example.com>' }) });
        const b = createExec({ stdout: JSON.stringify({ versions: '0.0.0-stage' }) });
        const c = createExec({ stdout: JSON.stringify({ versions: ['1.0.0'], _npmUser: 'GitHub Actions <npm-oidc-no-reply@github.com>' }) });

        expect(await new NodeNpmCli({ execFn: a.execFn }).view('x', { registry: REG })).toEqual({
            versions: ['1.0.0', '1.1.0'],
            publishedByOidc: false,
        });
        expect(a.calls[0]?.args).toEqual(['view', 'x@latest', 'versions', '_npmUser', '--json', '--registry', REG]);
        expect(await new NodeNpmCli({ execFn: b.execFn }).view('x', { registry: REG })).toEqual({
            versions: ['0.0.0-stage'],
            publishedByOidc: false,
        });
        expect(await new NodeNpmCli({ execFn: c.execFn }).view('x', { registry: REG })).toEqual({
            versions: ['1.0.0'],
            publishedByOidc: true,
        });
    });

    it('should accept bare versions output when the publisher is missing', async () => {
        const a = createExec({ stdout: '["1.0.0","1.1.0"]' });
        const b = createExec({ stdout: '"1.0.0"' });

        expect(await new NodeNpmCli({ execFn: a.execFn }).view('x', { registry: REG })).toEqual({
            versions: ['1.0.0', '1.1.0'],
            publishedByOidc: false,
        });
        expect(await new NodeNpmCli({ execFn: b.execFn }).view('x', { registry: REG })).toEqual({
            versions: ['1.0.0'],
            publishedByOidc: false,
        });
    });

    it('should return undefined from view on E404', async () => {
        const { execFn } = createExec({ reject: { stdout: '{"error":{"code":"E404","summary":"Not Found"}}' } });

        expect(await new NodeNpmCli({ execFn }).view('x', { registry: REG })).toBeUndefined();
    });

    it('should build trust github argv', async () => {
        const { execFn, calls } = createExec({ stdout: '' });
        const cli = new NodeNpmCli({ execFn });

        await cli.trustGithub('x', {
            registry: REG,
            repository: 'o/r',
            workflow: 'release.yml',
        });
        await cli.trustGithub('x', {
            registry: REG,
            repository: 'o/r',
            workflow: 'release.yml',
            environment: 'prod',
        });

        expect(calls[0]?.args).toEqual([
            'trust',
            'github',
            'x',
            '--repository',
            'o/r',
            '--file',
            'release.yml',
            '--allow-publish',
            '--yes',
            '--json',
            '--registry',
            REG,
        ]);
        expect(calls[1]?.args).toEqual([
            'trust',
            'github',
            'x',
            '--repository',
            'o/r',
            '--file',
            'release.yml',
            '--environment',
            'prod',
            '--allow-publish',
            '--yes',
            '--json',
            '--registry',
            REG,
        ]);
    });

    it('should throw NpmCliError with code and detail from stdout JSON', async () => {
        const { execFn } = createExec({ reject: { stdout: '{"error":{"code":"E403","summary":"Forbidden","authUrl":"u"}}' } });
        const err = await new NodeNpmCli({ execFn })
            .trustGithub('x', {
                registry: REG,
                repository: 'o/r',
                workflow: 'w.yml',
            })
            .catch((e) => e);

        expect(err).toBeInstanceOf(NpmCliError);
        expect(err.code).toBe('E403');
        expect(err.message).toBe('Forbidden');
        expect(err.detail.authUrl).toBe('u');
    });

    it('should use ENPMCLI and stderr message when stdout is not JSON', async () => {
        const { execFn } = createExec({ reject: { stdout: 'nope', stderr: 'boom happened' } });
        const err = await new NodeNpmCli({ execFn })
            .trustGithub('x', {
                registry: REG,
                repository: 'o/r',
                workflow: 'w.yml',
            })
            .catch((e) => e);

        expect(err).toBeInstanceOf(NpmCliError);
        expect(err.code).toBe('ENPMCLI');
        expect(err.message).toBe('boom happened');
    });

    it('should stage publish in a temp dir and remove it', async () => {
        const { execFn, calls } = createExec({ stdout: '{}' });
        const files: Record<string, string> = {};
        const removed: string[] = [];
        const cli = new NodeNpmCli({
            cwd: '/project',
            execFn,
            tmpDirFn: async () => '/tmp/stage',
            writeFileFn: async (fp, c) => {
                files[fp] = c;
            },
            rmFn: async (dp) => {
                removed.push(dp);
            },
        });

        await cli.stagePublish(
            { manifest: { name: 'x', version: '0.0.0-stage' }, readme: '# x' },
            {
                registry: REG,
                tag: 'stage',
                access: 'public',
            },
        );

        expect(JSON.parse(files['/tmp/stage/package.json'] as string)).toEqual({ name: 'x', version: '0.0.0-stage' });
        expect(files['/tmp/stage/README.md']).toBe('# x');
        expect(calls[0]?.args).toEqual([
            'stage',
            'publish',
            '/tmp/stage',
            '--tag',
            'stage',
            '--access',
            'public',
            '--json',
            '--registry',
            REG,
        ]);
        // npm runs in the project so its .npmrc (and auth) still applies.
        expect(calls[0]?.options.cwd).toBe('/project');
        expect(removed).toEqual(['/tmp/stage']);
    });

    it('should remove temp dir when stage publish fails', async () => {
        const { execFn } = createExec({ reject: new Error('fail') });
        const removed: string[] = [];
        const cli = new NodeNpmCli({
            execFn,
            tmpDirFn: async () => '/tmp/stage',
            writeFileFn: async () => {},
            rmFn: async (dp) => {
                removed.push(dp);
            },
        });

        await expect(cli.stagePublish(
            { manifest: { name: 'x', version: '0.0.0-stage' }, readme: '' },
            {
                registry: REG,
                tag: 'stage',
                access: 'public',
            },
        )).rejects.toBeInstanceOf(NpmCliError);
        expect(removed).toEqual(['/tmp/stage']);
    });
});

describe('src/core/npm-cli/memory', () => {
    it('should track staged packages and calls', async () => {
        const cli = new MemoryNpmCli();

        expect(await cli.view('x', { registry: REG })).toBeUndefined();
        await cli.stagePublish(
            { manifest: { name: 'x', version: '0.0.0-stage' }, readme: '' },
            {
                registry: REG,
                tag: 'stage',
                access: 'public',
            },
        );
        expect(await cli.view('x', { registry: REG })).toEqual({ versions: ['0.0.0-stage'], publishedByOidc: false });
        expect(cli.calls.map((c) => c.method)).toEqual(['view', 'stagePublish', 'view']);
    });

    it('should reject whoami without user and honor failures', async () => {
        const failure = new Error('x');
        const cli = new MemoryNpmCli({
            user: undefined,
            failures: { trustGithub: { bad: failure } },
        });
        const o = {
            registry: REG,
            repository: 'o/r',
            workflow: 'w.yml',
        };

        await expect(cli.whoami({ registry: REG })).rejects.toMatchObject({ code: 'ENEEDAUTH' });
        await expect(cli.trustGithub('bad', o)).rejects.toBe(failure);
        await expect(cli.trustGithub('ok', o)).resolves.toBeUndefined();
        expect(await new MemoryNpmCli().version()).toBe('11.20.0');
    });
});
