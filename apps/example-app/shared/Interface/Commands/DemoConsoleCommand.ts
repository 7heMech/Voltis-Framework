import { defineSignature } from 'voltis/console';
import { ConsoleCommand } from './ConsoleCommand';

/**
 * Showcase for the console output components. Simulates a long-running
 * command with short sleeps so the spinner, task list, and progress bar
 * can be watched doing their thing.
 *
 * Worth trying in its degraded modes too — the same command produces
 * clean plain-line output under `--no-ansi`, in a CI pipe, or with
 * `--quiet`:
 *
 *   bun voltis demo:console
 *   bun voltis demo:console --no-ansi
 *   bun voltis demo:console --quiet
 */
export class DemoConsoleCommand extends ConsoleCommand
{
    public static override readonly displayName: string = 'DemoConsoleCommand';

    public static readonly signature = defineSignature('demo:console');

    public static readonly description =
        'Showcase the console output components: spinner, task list, and progress bar.';

    public async handle(): Promise<number>
    {
        this.io.info('Simulating a long-running command...');
        this.io.newline();

        // Spinner — manual control: update the text mid-flight, then
        // resolve it with an outcome line.
        const spinner = await this.io.spinner('Contacting the demo provider');
        await Bun.sleep(900);
        spinner.update('Negotiating a session');
        await Bun.sleep(900);
        spinner.succeed('Provider connected');

        // Task list — steps run in order; the third demonstrates a skip.
        await this.io.tasks([
            {
                title: 'Resolve configuration',
                task: async () => { await Bun.sleep(700); },
            },
            {
                title: 'Warm the cache',
                task: async () => { await Bun.sleep(700); },
            },
            {
                title: 'Publish assets',
                task: async () => { await Bun.sleep(700); },
                skip: () => 'nothing new to publish',
            },
        ]);

        // Progress bar — 24 simulated records.
        const progressBar = await this.io.progress(24, { label: 'Importing records' });

        for (let importedRecords = 0; importedRecords < 24; importedRecords += 1)
        {
            await Bun.sleep(120);
            progressBar.advance();
        }

        progressBar.finish();

        this.io.newline();

        return this.succeed('Demo complete — try it again with --no-ansi or --quiet.');
    }
}
