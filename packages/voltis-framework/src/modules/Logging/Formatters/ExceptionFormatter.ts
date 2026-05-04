export type SerialisedException = {
    readonly name: string;
    readonly message: string;
    readonly stack: readonly string[];
    readonly cause?: SerialisedException;
};

/**
 * Turns an `Error` into either a plain object (for JSON output) or a
 * coloured multi-line string (for pretty terminal output). Walks the
 * `cause` chain so wrapped errors keep their full context.
 *
 * Pretty rendering deliberately avoids `chalk` here because this class is
 * shared between the pretty and JSON paths; the {@link PrettyFormatter} adds
 * ANSI colour around the multi-line string returned by `toMultilineString`.
 *
 * Circular `cause` chains (e.g. `errA.cause = errB; errB.cause = errA`) are
 * detected via a `Set` of already-visited values threaded through the
 * recursion. A cycle is replaced with a `CircularCause` sentinel entry rather
 * than recursing infinitely.
 */
export class ExceptionFormatter
{
    public toSerialisableObject(error: unknown, seen: Set<unknown> = new Set()): SerialisedException
    {
        if (error instanceof Error)
        {
            seen.add(error);

            const stackLines = this.parseStackLines(error.stack);
            const causeError = (error as { cause?: unknown }).cause;

            let serialisedCause: SerialisedException | undefined;

            if (causeError !== undefined && causeError !== null)
            {
                if (seen.has(causeError))
                {
                    serialisedCause = {
                        name: "CircularCause",
                        message: "[Circular cause chain detected — this error is already an ancestor in the cause chain]",
                        stack: [],
                    };
                }
                else
                {
                    serialisedCause = this.toSerialisableObject(causeError, seen);
                }
            }

            return {
                name: error.name,
                message: error.message,
                stack: stackLines,
                ...(serialisedCause !== undefined ? { cause: serialisedCause } : {}),
            };
        }

        return {
            name: "NonErrorThrown",
            message: this.coerceToString(error),
            stack: [],
        };
    }

    public toMultilineString(error: unknown, indent: string = "  "): string
    {
        const serialised = this.toSerialisableObject(error);
        return this.renderSerialised(serialised, indent);
    }

    private renderSerialised(serialised: SerialisedException, indent: string): string
    {
        const headerLine = `${serialised.name}: ${serialised.message}`;
        const stackLines = serialised.stack.map((stackLine) => `${indent}at ${stackLine}`);

        const renderedSections: string[] = [headerLine, ...stackLines];

        if (serialised.cause !== undefined)
        {
            renderedSections.push(`${indent}Caused by:`);
            renderedSections.push(this.renderSerialised(serialised.cause, `${indent}  `));
        }

        return renderedSections.join("\n");
    }

    private parseStackLines(stack: string | undefined): readonly string[]
    {
        if (typeof stack !== "string")
        {
            return [];
        }

        const allLines = stack.split("\n");

        // First line is "Name: message" — already captured separately.
        return allLines
            .slice(1)
            .map((line) => line.trim().replace(/^at\s+/u, ""))
            .filter((line) => line.length > 0);
    }

    private coerceToString(value: unknown): string
    {
        if (typeof value === "string")
        {
            return value;
        }

        try
        {
            return JSON.stringify(value);
        }
        catch
        {
            return String(value);
        }
    }
}
