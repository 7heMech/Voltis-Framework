import { LogMessageSanitiser } from "@voltis/modules/Logging/LogMessageSanitiser";

export type SerialisedException = {
    readonly name: string;
    readonly message: string;
    readonly stack: readonly string[];
    readonly cause?: SerialisedException;
};

/**
 * Turns an `Error` into either a plain object (for JSON output) or a
 * multi-line string (for pretty terminal output). Walks the `cause` chain
 * so wrapped errors keep their full context.
 *
 * Rendering deliberately avoids `chalk` here because this class is shared
 * between the pretty and JSON paths; the {@link PrettyFormatter} adds ANSI
 * colour around the multi-line string returned by `toMultilineString`.
 *
 * The two outputs are escaped differently. `toMultilineString` escapes each
 * name, message and stack frame with {@link LogMessageSanitiser} as it
 * writes them, so an error message holding a line break or an ANSI escape
 * cannot forge a line or drive the terminal. `toSerialisableObject` keeps
 * every value as it is, and the JSON formatter escapes the whole serialised
 * line.
 *
 * The frames come from `error.stack`, which begins with the error's name
 * and message as they were when `stack` was first read. That header is
 * removed whole, however many lines the message spans, so no line of the
 * message is reported as a stack frame. When the name or message changed
 * after `stack` was first read, the header can no longer be matched, and
 * only the run of frame lines that ends the stack is kept: a line of the
 * old message that looks like a frame and sits directly above the real
 * frames is then the one line that cannot be told apart from them.
 *
 * Circular `cause` chains (e.g. `errA.cause = errB; errB.cause = errA`) are
 * detected via a `Set` of already-visited values threaded through the
 * recursion. A cycle is replaced with a `CircularCause` sentinel entry rather
 * than recursing infinitely.
 */
export class ExceptionFormatter
{
    /** A frame line of a V8 or JavaScriptCore stack: indented, then `at `. */
    private static readonly STACK_FRAME_LINE_PATTERN = /^\s+at\s/u;

    public toSerialisableObject(error: unknown, seen: Set<unknown> = new Set()): SerialisedException
    {
        if (error instanceof Error)
        {
            seen.add(error);

            const stackFrames = this.parseStackFrames(error);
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
                name: String(error.name),
                message: String(error.message),
                stack: stackFrames,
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
        const name = LogMessageSanitiser.sanitise(serialised.name);
        const message = LogMessageSanitiser.sanitise(serialised.message);
        const headerLine = `${name}: ${message}`;
        const stackLines = serialised.stack.map(
            (stackFrame) => `${indent}at ${LogMessageSanitiser.sanitise(stackFrame)}`
        );

        const renderedSections: string[] = [headerLine, ...stackLines];

        if (serialised.cause !== undefined)
        {
            renderedSections.push(`${indent}Caused by:`);
            renderedSections.push(this.renderSerialised(serialised.cause, `${indent}  `));
        }

        return renderedSections.join("\n");
    }

    private parseStackFrames(error: Error): readonly string[]
    {
        const stack = error.stack;

        if (typeof stack !== "string")
        {
            return [];
        }

        return this.removeStackHeader(stack, error)
            .split("\n")
            .map((line) => line.trim().replace(/^at\s+/u, ""))
            .filter((line) => line.length > 0);
    }

    /**
     * Removes the `name: message` header (`name` alone when the message is
     * empty) from the front of a stack. When the stack does not begin with
     * the error's current name and message, because either changed after
     * `stack` was first read, only the run of frame lines that ends the
     * stack is kept.
     */
    private removeStackHeader(stack: string, error: Error): string
    {
        const name = String(error.name);
        const message = String(error.message);
        const header = message === "" ? name : `${name}: ${message}`;

        if (stack === header || stack.startsWith(`${header}\n`))
        {
            return stack.slice(header.length);
        }

        const stackLines = stack.trimEnd().split("\n");
        let firstFrameLineIndex = stackLines.length;

        while (firstFrameLineIndex > 0 && this.isStackFrameLine(stackLines[firstFrameLineIndex - 1]!))
        {
            firstFrameLineIndex -= 1;
        }

        return stackLines.slice(firstFrameLineIndex).join("\n");
    }

    private isStackFrameLine(line: string): boolean
    {
        return ExceptionFormatter.STACK_FRAME_LINE_PATTERN.test(line);
    }

    private coerceToString(value: unknown): string
    {
        if (typeof value === "string")
        {
            return value;
        }

        try
        {
            // `JSON.stringify` returns `undefined` for `undefined`, a
            // function or a symbol, though its declared return type is
            // `string`.
            const serialisedValue: string | undefined = JSON.stringify(value);

            return serialisedValue ?? String(value);
        }
        catch
        {
            return String(value);
        }
    }
}
