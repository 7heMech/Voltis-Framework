/**
 * Stub for `create:command` — mirrors the userland command shape: the
 * app-level `ConsoleCommand` extension point (never the framework base
 * directly), a literal-only signature the manifest extractor can read,
 * and a `handle()` returning an exit code.
 *
 * `\${...}` inside the template is escaped so it lands verbatim in the
 * generated file's own template literals.
 */
export const commandStub: string = `import { defineSignature, type Input } from 'voltis/console';

import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';

export class {{ className }} extends ConsoleCommand
{
    public static override readonly displayName: string = '{{ className }}';

    public static readonly signature = defineSignature('{{ commandName }}')
        .argument('name', { description: 'Describe this argument' });

    public static readonly description = 'Describe what {{ commandName }} does.';

    public async handle(input: Input<typeof {{ className }}.signature>): Promise<number>
    {
        this.io.info(\`Running {{ commandName }} for '\${input.argument('name')}'...\`);

        // TODO: implement the command.

        return this.succeed('Done.');
    }
}
`;
