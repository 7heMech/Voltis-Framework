import type { CommandOutput } from "./Contracts/CommandOutput";

/** The terminal: lines through the console, and a child's output as it arrives. */
export class ConsoleOutput implements CommandOutput
{
    public line(text: string): void
    {
        console.log(text);
    }

    public errorLine(text: string): void
    {
        console.error(text);
    }

    public write(text: string): void
    {
        process.stdout.write(text);
    }

    public writeError(text: string): void
    {
        process.stderr.write(text);
    }
}
