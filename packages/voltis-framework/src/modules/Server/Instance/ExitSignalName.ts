/**
 * How the signal that ended a child process is written in a message, a
 * log record and a status file. Bun reports a signal by its name, such
 * as `SIGTERM`, and a signal the platform gives no name, such as a Linux
 * real-time signal, by its number.
 */
export class ExitSignalName
{
    public static readonly displayName: string = "ExitSignalName";

    /**
     * The signal's name, `signal <number>` for a signal with no name, or
     * `null` when no signal ended the process.
     */
    public static of(signalCode: NodeJS.Signals | number): string;
    public static of(signalCode: NodeJS.Signals | number | null): string | null;
    public static of(signalCode: NodeJS.Signals | number | null): string | null
    {
        if (typeof signalCode === "number")
        {
            return `signal ${signalCode}`;
        }

        return signalCode;
    }
}
