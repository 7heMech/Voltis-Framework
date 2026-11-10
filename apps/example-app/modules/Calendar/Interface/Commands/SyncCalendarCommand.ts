import { config } from 'voltis/config';
import { defineSignature, type CommandContext, type Input } from 'voltis/console';

import { SyncCalendarJob } from '@modules/Calendar/Application/Jobs/SyncCalendarJob';
import { CalendarEventConflictChecker } from '@modules/Calendar/Domain/Services/CalendarEventConflictChecker';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';

// CLI commands live in Interface/Commands/ because the CLI is another
// interface to the application, like HTTP. This command is auto-discovered
// from its static signature — no registration anywhere.
export class SyncCalendarCommand extends ConsoleCommand
{
    public static override readonly displayName: string = 'SyncCalendarCommand';

    public static readonly signature = defineSignature('calendar:sync')
        .argument('provider', { default: 'google', description: 'Calendar provider to sync from' })
        .flag('dry-run', { description: 'Report what would sync without writing anything' });

    public static readonly description = 'Synchronise calendar events from an external provider.';

    // Constructor injection resolves through the dependency map — domain
    // services, repositories, and adapters all arrive the same way.
    public constructor(private readonly conflictChecker: CalendarEventConflictChecker)
    {
        super();
    }

    public async handle(
        input: Input<typeof SyncCalendarCommand.signature>,
        context: CommandContext
    ): Promise<number>
    {
        const provider = input.argument('provider');

        this.io.info(`Syncing calendar events from '${this.io.sanitise(provider)}'...`);

        this.io.comment(`Command '${context.commandName}' ran from ${this.io.sanitise(context.basePath)}`, { verbosity: 1 });

        if (input.option('dry-run'))
        {
            this.io.comment('Dry run — no events will be written.');
            // The injected domain service is showcased here; real conflict
            // checking arrives once CalendarEventConflictChecker is implemented.
            this.io.comment(
                `Conflict checker resolved via DI: ${this.conflictChecker instanceof CalendarEventConflictChecker}`
            );

            return this.succeed(`Calendar sync for '${this.io.sanitise(provider)}' complete.`);
        }

        // The sync runs as a job. Under the sync driver, the default, it runs
        // here and now, and a failure comes back to this call; under the
        // database driver a queue worker runs it, retrying a failed attempt
        // as SyncCalendarJob declares.
        await this.queue(SyncCalendarJob, { provider: provider });

        return this.succeed(
            `Calendar sync for '${this.io.sanitise(provider)}' queued on the ` +
            `'${this.io.sanitise(config.getOrFail<string>('queue.default'))}' queue connection.`
        );
    }
}
