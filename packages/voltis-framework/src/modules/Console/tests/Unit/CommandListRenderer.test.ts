import { describe, expect, test } from "bun:test";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { CommandListRenderer, type CommandListEntry } from "@voltis/modules/Console/Rendering/CommandListRenderer";
import { GlobalOptionDefinitions } from "@voltis/modules/Console/Signature/GlobalOptionDefinitions";

type CapturedIo = {
    readonly io: ConsoleIo;
    readonly stdout: () => string;
};

/**
 * A plain-text IO: ANSI forced off so styled fragments compare as raw
 * strings, non-TTY streams so nothing attempts interactivity.
 */
function createCapturedIo(verbosity: Verbosity = Verbosity.Normal): CapturedIo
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
    const io = new ConsoleIo({ verbosity: verbosity, interactive: false, ansiMode: AnsiMode.Never }, streams);

    return { io: io, stdout: () => stdoutText };
}

function renderList(
    entries: readonly CommandListEntry[],
    options?: { readonly showBanner?: boolean; readonly verbosity?: Verbosity }
): Promise<string>
{
    const captured = createCapturedIo(options?.verbosity ?? Verbosity.Normal);
    const renderer = new CommandListRenderer(captured.io);

    return renderer
        .render({
            entries: entries,
            frameworkVersion: "9.9.9-test",
            showBanner: options?.showBanner ?? false,
        })
        .then(() => captured.stdout());
}

/** Index of `fragment` in `text`, asserting it exists exactly once. */
function indexOfOnce(text: string, fragment: string): number
{
    const firstIndex = text.indexOf(fragment);

    expect(firstIndex).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(fragment, firstIndex + 1)).toBe(-1);

    return firstIndex;
}

describe("CommandListRenderer", () => {
    describe("header and usage", () => {
        test("renders the framework version header and the generic usage line", async () => {
            const stdout = await renderList([{ name: "build", description: "Bundle the app" }]);

            expect(stdout).toContain("Voltis Framework 9.9.9-test");
            expect(stdout).toContain("Usage:");
            expect(stdout).toContain("voltis <command> [arguments] [options]");
        });

        test("renders every global option row from the shared definitions, so the list can never drift from the parser", async () => {
            const stdout = await renderList([{ name: "build", description: "" }]);

            expect(stdout).toContain("Global options:");

            for (const row of GlobalOptionDefinitions.rows())
            {
                expect(stdout).toContain(row.flags);
                expect(stdout).toContain(row.description);
            }
        });
    });

    describe("grouping by colon namespace", () => {
        test("root commands come first (sorted), then each namespace under its own heading (alphabetically)", async () => {
            const stdout = await renderList([
                { name: "calendar:sync", description: "Sync external calendars" },
                { name: "build", description: "Bundle the app" },
                { name: "alpha", description: "First of the root commands" },
                { name: "calendar:list", description: "List calendars" },
                { name: "key:generate", description: "Generate an app key" },
            ]);

            const alphaIndex = indexOfOnce(stdout, "alpha");
            const buildIndex = indexOfOnce(stdout, "build");
            const calendarListIndex = indexOfOnce(stdout, "calendar:list");
            const calendarSyncIndex = indexOfOnce(stdout, "calendar:sync");
            const keyGenerateIndex = indexOfOnce(stdout, "key:generate");

            // Ungrouped roots sorted, then calendar:* sorted, then key:*.
            expect(alphaIndex).toBeLessThan(buildIndex);
            expect(buildIndex).toBeLessThan(calendarListIndex);
            expect(calendarListIndex).toBeLessThan(calendarSyncIndex);
            expect(calendarSyncIndex).toBeLessThan(keyGenerateIndex);
        });

        test("a namespace heading line renders once per namespace, above its commands", async () => {
            const stdout = await renderList([
                { name: "calendar:sync", description: "" },
                { name: "calendar:list", description: "" },
            ]);

            // The heading is the bare namespace on its own line.
            const headingIndex = indexOfOnce(stdout, "   calendar\n");

            expect(headingIndex).toBeLessThan(stdout.indexOf("calendar:list"));
        });

        test("namespaced commands never leak into the root group", async () => {
            const stdout = await renderList([
                { name: "zeta", description: "Root command" },
                { name: "calendar:sync", description: "Namespaced command" },
            ]);

            // "calendar" sorts before "zeta", so if grouping failed the
            // namespaced entry would render first. Grouping puts every
            // root command above every namespace section instead.
            expect(indexOfOnce(stdout, "zeta")).toBeLessThan(stdout.indexOf("calendar:sync"));
        });
    });

    describe("description column alignment", () => {
        test("descriptions start at the same column regardless of command-name length", async () => {
            const stdout = await renderList([
                { name: "a", description: "Short-name description" },
                { name: "considerably:longer-name", description: "Long-name description" },
            ]);

            const lines = stdout.split("\n");
            const shortNameLine = lines.find((line) => line.includes("Short-name description"));
            const longNameLine = lines.find((line) => line.includes("Long-name description"));

            expect(shortNameLine).toBeDefined();
            expect(longNameLine).toBeDefined();

            expect((shortNameLine as string).indexOf("Short-name description"))
                .toBe((longNameLine as string).indexOf("Long-name description"));
        });
    });

    describe("banner gating", () => {
        test("showBanner: false renders no banner — the version header is the first content line", async () => {
            const stdout = await renderList([{ name: "build", description: "" }], { showBanner: false });

            const firstContentLine = stdout.split("\n").find((line) => line.trim().length > 0);

            expect(firstContentLine).toContain("Voltis Framework 9.9.9-test");
        });

        test("a quiet run suppresses the entire list view — including the banner — even when showBanner is true", async () => {
            // `banner()` early-returns on quiet before its lazy figlet
            // import, and every list line is gated at Normal verbosity,
            // so quiet stdout is byte-for-byte empty.
            const stdout = await renderList(
                [{ name: "build", description: "Bundle the app" }],
                { showBanner: true, verbosity: Verbosity.Quiet }
            );

            expect(stdout).toBe("");
        });
    });

    describe("empty command set", () => {
        test("renders header and global options but omits the Available commands section entirely", async () => {
            const stdout = await renderList([]);

            expect(stdout).toContain("Voltis Framework 9.9.9-test");
            expect(stdout).toContain("Global options:");
            expect(stdout).not.toContain("Available commands:");
        });
    });
});
