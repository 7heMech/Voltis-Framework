/**
 * Reads an error's stack frames out of `error.stack`, one string per
 * frame, with the leading `at ` removed.
 *
 * `error.stack` begins with the error's name and message as they were
 * when `stack` was first read. That header is removed whole, however many
 * lines the message spans, so no line of the message is reported as a
 * stack frame. When the name or message changed after `stack` was first
 * read, the header can no longer be matched, and only the run of frame
 * lines that ends the stack is kept: a line of the old message that looks
 * like a frame and sits directly above the real frames is then the one
 * line that cannot be told apart from them.
 */
export class StackFrameParser
{
    public static readonly displayName: string = "StackFrameParser";

    /** A frame line of a V8 or JavaScriptCore stack: indented, then `at `. */
    private static readonly STACK_FRAME_LINE_PATTERN = /^\s+at\s/u;

    /** The frames of the error's stack, or none when it has no stack to read. */
    public static framesOf(error: Error): readonly string[]
    {
        const stack: unknown = error.stack;

        if (typeof stack !== "string")
        {
            return [];
        }

        return StackFrameParser.removeStackHeader(stack, error)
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
    private static removeStackHeader(stack: string, error: Error): string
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

        while (firstFrameLineIndex > 0 && StackFrameParser.isStackFrameLine(stackLines[firstFrameLineIndex - 1]!))
        {
            firstFrameLineIndex -= 1;
        }

        return stackLines.slice(firstFrameLineIndex).join("\n");
    }

    private static isStackFrameLine(line: string): boolean
    {
        return StackFrameParser.STACK_FRAME_LINE_PATTERN.test(line);
    }
}
