import { describe, expect, test } from "bun:test";

import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { ArgumentKind, type SignatureGrammarView } from "#voltis/modules/Console/Signature/SignatureDefinitions";
import { SignatureUsageComposer } from "#voltis/modules/Console/Signature/SignatureUsageComposer";

/**
 * The composer turns a signature grammar into plain usage/help text:
 * `<name>` marks a required positional, `[name]` an optional one, a
 * trailing `...` marks the array argument, and a single `[options]`
 * token stands in for the whole option set. Styling belongs to the IO
 * renderers, so everything asserted here is exact plain-string output.
 */
const composer = new SignatureUsageComposer();

describe("SignatureUsageComposer", () => {
    describe("composeUsageLine", () => {
        test("a command with no arguments and no options is just the binary and the command name", () => {
            const signature = defineSignature("migrate");

            expect(composer.composeUsageLine(signature)).toBe("voltis migrate");
        });

        test("a required argument renders in angle brackets", () => {
            const signature = defineSignature("deploy").argument("target");

            expect(composer.composeUsageLine(signature)).toBe("voltis deploy <target>");
        });

        test("an optional argument (one with a default) renders in square brackets", () => {
            const signature = defineSignature("deploy").argument("target", { default: "production" });

            expect(composer.composeUsageLine(signature)).toBe("voltis deploy [target]");
        });

        test("a required array argument renders with a trailing ellipsis inside angle brackets", () => {
            const signature = defineSignature("cache:forget").array("keys");

            expect(composer.composeUsageLine(signature)).toBe("voltis cache:forget <keys...>");
        });

        test("an optional array argument renders with the ellipsis inside square brackets", () => {
            const signature = defineSignature("cache:forget").array("keys", { optional: true });

            expect(composer.composeUsageLine(signature)).toBe("voltis cache:forget [keys...]");
        });

        test("declaring any option or flag appends exactly one [options] token, however many there are", () => {
            const singleFlag = defineSignature("build").flag("minify");
            const manyOptions = defineSignature("build")
                .flag("minify")
                .option("outdir", { default: "dist" })
                .option("define", { array: true, optional: true });

            expect(composer.composeUsageLine(singleFlag)).toBe("voltis build [options]");
            expect(composer.composeUsageLine(manyOptions)).toBe("voltis build [options]");
        });

        test("a full grammar composes in declaration order: command, positionals, then [options]", () => {
            const signature = defineSignature("email:send")
                .argument("user")
                .argument("channel", { default: "mail" })
                .option("queue", { shortcut: "Q" })
                .flag("force");

            expect(composer.composeUsageLine(signature)).toBe("voltis email:send <user> [channel] [options]");
        });

        test("a required argument followed by a required array keeps both markers", () => {
            const signature = defineSignature("cache:seed").argument("namespace").array("keys");

            expect(composer.composeUsageLine(signature)).toBe("voltis cache:seed <namespace> <keys...>");
        });
    });

    describe("composeCommandHelp — usage line", () => {
        test("the help view carries the same usage line composeUsageLine produces", () => {
            const signature = defineSignature("deploy").argument("target").flag("force");

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.usageLine).toBe(composer.composeUsageLine(signature));
            expect(helpText.usageLine).toBe("voltis deploy <target> [options]");
        });
    });

    describe("composeCommandHelp — argument rows", () => {
        test("a required argument with a description renders the description followed by [required]", () => {
            const signature = defineSignature("deploy").argument("target", { description: "The deploy target" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.argumentRows).toEqual([["target", "The deploy target [required]"]]);
        });

        test("a defaulted argument shows [default: ...] instead of [required]", () => {
            const signature = defineSignature("deploy")
                .argument("target", { description: "The deploy target", default: "production" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.argumentRows).toEqual([["target", "The deploy target [default: production]"]]);
        });

        test("a defaulted argument with no description shows the default marker alone", () => {
            const signature = defineSignature("deploy").argument("target", { default: "production" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.argumentRows).toEqual([["target", "[default: production]"]]);
        });

        test("an array argument's row label carries the ellipsis", () => {
            const signature = defineSignature("cache:forget").array("keys", { description: "Cache keys to drop" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.argumentRows).toEqual([["keys...", "Cache keys to drop [required]"]]);
        });

        test("an optional array argument with no description composes an empty description cell", () => {
            const signature = defineSignature("cache:forget").array("keys", { optional: true });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.argumentRows).toEqual([["keys...", ""]]);
        });

        test("rows follow declaration order", () => {
            const signature = defineSignature("email:send")
                .argument("user")
                .argument("channel", { default: "mail" })
                .array("attachments", { optional: true });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.argumentRows.map((row) => row[0])).toEqual(["user", "channel", "attachments..."]);
        });
    });

    describe("composeCommandHelp — option rows", () => {
        test("a flag without a shortcut is padded with four spaces to align with shortcut rows", () => {
            const signature = defineSignature("build").flag("minify", { description: "Minify the bundle" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.optionRows).toEqual([["    --minify", "Minify the bundle"]]);
        });

        test("a flag with a shortcut renders '-x, --name'", () => {
            const signature = defineSignature("build").flag("force", { shortcut: "f", description: "Skip prompts" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.optionRows).toEqual([["-f, --force", "Skip prompts"]]);
        });

        test("a valued option renders the =<value> placeholder on its long form", () => {
            const withShortcut = defineSignature("build").option("outdir", { shortcut: "o" });
            const withoutShortcut = defineSignature("build").option("outdir");

            expect(composer.composeCommandHelp(withShortcut).optionRows[0]?.[0]).toBe("-o, --outdir=<value>");
            expect(composer.composeCommandHelp(withoutShortcut).optionRows[0]?.[0]).toBe("    --outdir=<value>");
        });

        test("a required valued option's description ends with [required]", () => {
            const signature = defineSignature("email:send")
                .option("queue", { optional: false, description: "The queue to use" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.optionRows).toEqual([["    --queue=<value>", "The queue to use [required]"]]);
        });

        test("a defaulted option shows [default: ...] and stays unmarked as required", () => {
            const signature = defineSignature("build").option("outdir", { default: "dist" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.optionRows).toEqual([["    --outdir=<value>", "[default: dist]"]]);
        });

        test("an array option with no default is marked [required] by default", () => {
            const signature = defineSignature("lint").option("path", { array: true, description: "Paths to lint" });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.optionRows).toEqual([["    --path=<value>", "Paths to lint [required]"]]);
        });

        test("unicode descriptions pass through the rows unharmed", () => {
            const description = "Déjà-vu 🚀 mode — naïve façade";
            const signature = defineSignature("deploy").flag("fancy", { description: description });

            const helpText = composer.composeCommandHelp(signature);

            expect(helpText.optionRows[0]?.[1]).toBe(description);
        });
    });

    describe("manifest-shaped grammar views", () => {
        test("a hand-built SignatureGrammarView literal composes identically to a real signature", () => {
            // The composer's contract is the structural grammar view, so a
            // view rebuilt from the serialised manifest (no CommandSignature
            // instance involved) must produce the same text.
            const literalView: SignatureGrammarView = {
                commandName: "email:send",
                argumentDefinitions: [
                    { name: "user", kind: ArgumentKind.Single, required: true, defaultValue: null, description: null },
                ],
                optionDefinitions: [
                    {
                        name: "queue",
                        shortcut: "Q",
                        takesValue: true,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: null,
                    },
                ],
            };

            const equivalentSignature = defineSignature("email:send")
                .argument("user")
                .option("queue", { shortcut: "Q" });

            expect(composer.composeCommandHelp(literalView)).toEqual(
                composer.composeCommandHelp(equivalentSignature)
            );
            expect(composer.composeUsageLine(literalView)).toBe("voltis email:send <user> [options]");
        });

        test("a defaulted definition marked required shows the default and suppresses [required]", () => {
            // The default marker and the required marker are mutually
            // exclusive in one row — a caller can always satisfy a
            // defaulted field, so advertising it as required would lie.
            const literalView: SignatureGrammarView = {
                commandName: "probe",
                argumentDefinitions: [],
                optionDefinitions: [
                    {
                        name: "mode",
                        shortcut: null,
                        takesValue: true,
                        array: true,
                        required: true,
                        defaultValue: "fast",
                        description: "Run mode",
                    },
                ],
            };

            const helpText = composer.composeCommandHelp(literalView);

            expect(helpText.optionRows[0]?.[1]).toBe("Run mode [default: fast]");
            expect(helpText.optionRows[0]?.[1]).not.toContain("[required]");
        });
    });
});
