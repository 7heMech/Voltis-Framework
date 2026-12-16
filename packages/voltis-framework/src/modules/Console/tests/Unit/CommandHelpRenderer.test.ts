import { describe, expect, test } from "bun:test";

import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { CommandHelpRenderer } from "#voltis/modules/Console/Rendering/CommandHelpRenderer";
import { ArgumentKind, type SignatureGrammarView } from "#voltis/modules/Console/Signature/SignatureDefinitions";
import { SignatureUsageComposer } from "#voltis/modules/Console/Signature/SignatureUsageComposer";

type CapturedIo = {
    readonly io: ConsoleIo;
    readonly stdout: () => string;
};

function createCapturedIo(): CapturedIo
{
    let stdoutText = "";

    const stdoutStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stdoutText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const stderrStream = {
        isTTY: false,
        write: function (): boolean
        {
            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const streams: ConsoleIoStreams = { stdout: stdoutStream, stderr: stderrStream };
    const io = new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        streams
    );

    return { io: io, stdout: () => stdoutText };
}

/**
 * A hand-built grammar view — the exact shape the manifest rebuilds
 * for a command whose class was never loaded. Rendering from this
 * literal proves help needs nothing beyond the serialised grammar.
 */
const reportStatsGrammar: SignatureGrammarView = {
    commandName: "report:stats",
    argumentDefinitions: [
        {
            name: "user",
            kind: ArgumentKind.Single,
            required: true,
            defaultValue: null,
            description: "The user id",
        },
        {
            name: "period",
            kind: ArgumentKind.Single,
            required: false,
            defaultValue: "monthly",
            description: "Aggregation period",
        },
    ],
    optionDefinitions: [
        {
            name: "to",
            shortcut: "t",
            takesValue: true,
            array: false,
            required: false,
            defaultValue: "ops",
            description: "Recipient team",
        },
        {
            name: "force",
            shortcut: null,
            takesValue: false,
            array: false,
            required: false,
            defaultValue: null,
            description: "Skip confirmation",
        },
    ],
};

const bareGrammar: SignatureGrammarView = {
    commandName: "noop:run",
    argumentDefinitions: [],
    optionDefinitions: [],
};

function renderHelp(grammar: SignatureGrammarView, description: string | null): string
{
    const captured = createCapturedIo();
    const renderer = new CommandHelpRenderer(captured.io);

    renderer.render({
        commandName: grammar.commandName,
        description: description,
        helpText: new SignatureUsageComposer().composeCommandHelp(grammar),
    });

    return captured.stdout();
}

describe("CommandHelpRenderer", () => {
    describe("description section", () => {
        test("renders the description under its own heading when one is provided", () => {
            const stdout = renderHelp(reportStatsGrammar, "Send usage statistics to a team.");

            expect(stdout).toContain("Description:");
            expect(stdout).toContain("Send usage statistics to a team.");
        });

        test("omits the Description heading entirely when the description is null", () => {
            const stdout = renderHelp(reportStatsGrammar, null);

            expect(stdout).not.toContain("Description:");
        });
    });

    describe("usage line", () => {
        test("renders the composed usage line — required in angle brackets, optional in square brackets", () => {
            const stdout = renderHelp(reportStatsGrammar, null);

            expect(stdout).toContain("Usage:");
            expect(stdout).toContain("voltis report:stats <user> [period] [options]");
        });
    });

    describe("argument rows", () => {
        test("a required argument shows its description and the [required] marker", () => {
            const stdout = renderHelp(reportStatsGrammar, null);

            expect(stdout).toContain("Arguments:");
            expect(stdout).toContain("The user id [required]");
        });

        test("a defaulted argument shows its default instead of the [required] marker", () => {
            const stdout = renderHelp(reportStatsGrammar, null);

            expect(stdout).toContain("Aggregation period [default: monthly]");
        });
    });

    describe("option rows", () => {
        test("a valued option with a shortcut renders both forms plus its default", () => {
            const stdout = renderHelp(reportStatsGrammar, null);

            expect(stdout).toContain("Options:");
            expect(stdout).toContain("-t, --to=<value>");
            expect(stdout).toContain("Recipient team [default: ops]");
        });

        test("a flag without a shortcut renders the long form only, padded into the shortcut column", () => {
            const stdout = renderHelp(reportStatsGrammar, null);

            // The composer aligns shortcut-less options with four leading
            // spaces where "-x, " would sit — pin the padded form.
            expect(stdout).toContain("    --force");
            expect(stdout).toContain("Skip confirmation");
            expect(stdout).not.toContain("--force=<value>");
        });

        test("option descriptions align to one column across rows of different flag widths", () => {
            const stdout = renderHelp(reportStatsGrammar, null);

            const lines = stdout.split("\n");
            const toLine = lines.find((line) => line.includes("Recipient team"));
            const forceLine = lines.find((line) => line.includes("Skip confirmation"));

            expect(toLine).toBeDefined();
            expect(forceLine).toBeDefined();

            expect((toLine as string).indexOf("Recipient team"))
                .toBe((forceLine as string).indexOf("Skip confirmation"));
        });
    });

    describe("global options section", () => {
        test("always renders the shared global options, even for a command with no grammar of its own", () => {
            const stdout = renderHelp(bareGrammar, null);

            expect(stdout).toContain("Global options:");
            expect(stdout).toContain("-h, --help");
            expect(stdout).toContain("-V, --version");
        });
    });

    describe("section omission", () => {
        test("a grammar with no arguments and no options renders neither section heading", () => {
            const stdout = renderHelp(bareGrammar, null);

            // Case-sensitive checks: the ever-present "Global options:"
            // heading uses a lowercase 'o', so a capitalised "Options:"
            // can only come from the command's own (empty) section.
            expect(stdout).not.toContain("Arguments:");
            expect(stdout).not.toContain("Options:");
            expect(stdout).toContain("voltis noop:run");
        });
    });
});
