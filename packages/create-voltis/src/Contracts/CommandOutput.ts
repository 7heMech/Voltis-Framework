/**
 * Where the command writes: whole lines of its own, on standard output or
 * standard error, and a child command's output as it arrives. Text from
 * outside the command is sanitised before it is handed here.
 */
export interface CommandOutput
{
    line(text: string): void;
    errorLine(text: string): void;
    write(text: string): void;
    writeError(text: string): void;
}
