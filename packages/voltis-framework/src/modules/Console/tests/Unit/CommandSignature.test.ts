import { describe, expect, test } from "bun:test";

import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";
import { InvalidSignatureDefinitionError } from "#voltis/modules/Console/Errors/InvalidSignatureDefinitionError";
import { CommandSignature, defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { ArgumentKind } from "#voltis/modules/Console/Signature/SignatureDefinitions";

/**
 * The typed signature builder — the declaration surface every command
 * class assigns to `static signature`. Each authoring mistake has its
 * own throw site inside `CommandSignature`, and each error-path test
 * below pins WHICH site fired via a message fragment unique to that
 * branch, so deleting any single guard breaks exactly the test that
 * covers it.
 */
function captureSignatureError(declareSignature: () => unknown): InvalidSignatureDefinitionError
{
    try
    {
        declareSignature();
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(InvalidSignatureDefinitionError);

        return error as InvalidSignatureDefinitionError;
    }

    throw new Error("Expected the signature declaration to throw InvalidSignatureDefinitionError, but it completed.");
}

describe("CommandSignature", () => {
    describe("defineSignature — command names", () => {
        test("starts a chain that carries the command name with empty grammar lists", () => {
            const signature = defineSignature("migrate");

            expect(signature).toBeInstanceOf(CommandSignature);
            expect(signature.commandName).toBe("migrate");
            expect(signature.argumentDefinitions).toEqual([]);
            expect(signature.optionDefinitions).toEqual([]);
        });

        test("accepts colon-namespaced and dashed command names", () => {
            expect(defineSignature("key:generate").commandName).toBe("key:generate");
            expect(defineSignature("cache-clear").commandName).toBe("cache-clear");
        });

        test("rejects an empty command name via the command-name shape check", () => {
            const error = captureSignatureError(() => defineSignature(""));

            expect(error.message).toContain("Command name '' is invalid");
            expect(error.message).toContain("lowercase kebab-case segments joined by colons");
        });

        test("rejects command names containing any whitespace, including tab, newline and NBSP", () => {
            // \u00A0 (no-break space) is invisible in a diff \u2014 the shape
            // check rejects it like any other character outside the
            // kebab-and-colons charset.
            const invalidNames = ["key generate", "key\tgenerate", "key\ngenerate", "key\u00A0generate"];

            for (const invalidName of invalidNames)
            {
                const error = captureSignatureError(() => defineSignature(invalidName));

                expect(error.message).toContain("lowercase kebab-case segments joined by colons");
            }
        });

        test.each(["Reports:Generate", "deploy:\u{1F680}", "caf\u00E9:brew", "key_generate", ":run", "key:", "a::b", "-lead", "9key"])(
            "rejects the command name %j \u2014 the token is typed at a shell and embedded in output, so only ASCII kebab-and-colons is accepted",
            (invalidName) => {
                const error = captureSignatureError(() => defineSignature(invalidName));

                expect(error.message).toContain(`Command name '${invalidName}' is invalid`);
                expect(error.message).toContain("lowercase kebab-case segments joined by colons");
            }
        );

        test("accepts kebab-and-colons shapes \u2014 plain, namespaced, multi-segment, dashed and digit-bearing", () => {
            for (const validName of ["serve", "key:generate", "queue:work:retry", "cache:forget-all", "utf8:convert", "v"])
            {
                expect(defineSignature(validName).commandName).toBe(validName);
            }
        });
    });

    describe("argument() — single positional arguments", () => {
        test("a bare argument is required with no default and no description", () => {
            const signature = defineSignature("deploy").argument("target");

            expect(signature.argumentDefinitions).toEqual([
                {
                    name: "target",
                    kind: ArgumentKind.Single,
                    required: true,
                    defaultValue: null,
                    description: null,
                },
            ]);
        });

        test("a default value makes the argument optional and is recorded verbatim", () => {
            const signature = defineSignature("deploy").argument("target", { default: "production" });

            expect(signature.argumentDefinitions[0]).toEqual({
                name: "target",
                kind: ArgumentKind.Single,
                required: false,
                defaultValue: "production",
                description: null,
            });
        });

        test("an empty-string default still counts as a default — the argument becomes optional, not required", () => {
            // Guards against `default: ""` being conflated with `undefined`
            // by a truthiness check instead of the `!== undefined` test.
            const signature = defineSignature("deploy").argument("target", { default: "" });

            expect(signature.argumentDefinitions[0]?.required).toBe(false);
            expect(signature.argumentDefinitions[0]?.defaultValue).toBe("");
        });

        test("a description is recorded on the definition", () => {
            const signature = defineSignature("deploy").argument("target", { description: "The deploy target" });

            expect(signature.argumentDefinitions[0]?.description).toBe("The deploy target");
        });

        test("an optional argument may be followed by another defaulted argument", () => {
            const signature = defineSignature("deploy")
                .argument("target", { default: "production" })
                .argument("region", { default: "eu-west-1" });

            expect(signature.argumentDefinitions.map((definition) => definition.name)).toEqual([
                "target",
                "region",
            ]);
        });
    });

    describe("array() — the trailing array argument", () => {
        test("an array argument is required by default with kind 'array' and no default value", () => {
            const signature = defineSignature("cache:forget").array("keys");

            expect(signature.argumentDefinitions).toEqual([
                {
                    name: "keys",
                    kind: ArgumentKind.Array,
                    required: true,
                    defaultValue: null,
                    description: null,
                },
            ]);
        });

        test("optional: true makes the array argument accept zero values", () => {
            const signature = defineSignature("cache:forget").array("keys", { optional: true });

            expect(signature.argumentDefinitions[0]?.required).toBe(false);
        });

        test("an array argument records its description", () => {
            const signature = defineSignature("cache:forget").array("keys", { description: "Cache keys to drop" });

            expect(signature.argumentDefinitions[0]?.description).toBe("Cache keys to drop");
        });
    });

    describe("flag() — boolean options", () => {
        test("a flag never takes a value, is never required and defaults its shortcut to null", () => {
            const signature = defineSignature("build").flag("minify");

            expect(signature.optionDefinitions).toEqual([
                {
                    name: "minify",
                    shortcut: null,
                    takesValue: false,
                    array: false,
                    required: false,
                    defaultValue: null,
                    description: null,
                },
            ]);
        });

        test("a flag records its shortcut and description", () => {
            const signature = defineSignature("build").flag("force", { shortcut: "f", description: "Skip prompts" });

            expect(signature.optionDefinitions[0]?.shortcut).toBe("f");
            expect(signature.optionDefinitions[0]?.description).toBe("Skip prompts");
        });
    });

    describe("option() — valued options", () => {
        test("a bare valued option is optional with no default", () => {
            const signature = defineSignature("build").option("outdir");

            expect(signature.optionDefinitions).toEqual([
                {
                    name: "outdir",
                    shortcut: null,
                    takesValue: true,
                    array: false,
                    required: false,
                    defaultValue: null,
                    description: null,
                },
            ]);
        });

        test("a default value is recorded and the option stays optional", () => {
            const signature = defineSignature("build").option("outdir", { default: "dist" });

            expect(signature.optionDefinitions[0]?.defaultValue).toBe("dist");
            expect(signature.optionDefinitions[0]?.required).toBe(false);
        });

        test("optional: false makes a valued option required", () => {
            const signature = defineSignature("email:send").option("queue", { optional: false });

            expect(signature.optionDefinitions[0]?.required).toBe(true);
        });

        test("a default value wins over optional: false — the option is not required when it can fall back", () => {
            const signature = defineSignature("email:send").option("queue", { optional: false, default: "mail" });

            expect(signature.optionDefinitions[0]?.required).toBe(false);
            expect(signature.optionDefinitions[0]?.defaultValue).toBe("mail");
        });

        test("an empty-string option default is honoured, not treated as absent", () => {
            const signature = defineSignature("build").option("suffix", { default: "" });

            expect(signature.optionDefinitions[0]?.defaultValue).toBe("");
            expect(signature.optionDefinitions[0]?.required).toBe(false);
        });

        test("an array option requires at least one occurrence unless declared optional", () => {
            const requiredArray = defineSignature("lint").option("path", { array: true });
            const optionalArray = defineSignature("lint").option("ignore", { array: true, optional: true });

            expect(requiredArray.optionDefinitions[0]?.array).toBe(true);
            expect(requiredArray.optionDefinitions[0]?.required).toBe(true);
            expect(optionalArray.optionDefinitions[0]?.array).toBe(true);
            expect(optionalArray.optionDefinitions[0]?.required).toBe(false);
        });

        test("an option records its shortcut", () => {
            const signature = defineSignature("email:send").option("queue", { shortcut: "Q" });

            expect(signature.optionDefinitions[0]?.shortcut).toBe("Q");
        });
    });

    describe("the grammar view", () => {
        test("carries exactly what was declared, in declaration order, across a full chain", () => {
            const signature = defineSignature("email:send")
                .argument("user", { description: "The user id" })
                .argument("channel", { default: "mail" })
                .array("attachments", { optional: true })
                .option("queue", { shortcut: "Q", default: "default" })
                .flag("force", { shortcut: "f" })
                .option("tag", { array: true, optional: true });

            expect(signature.commandName).toBe("email:send");
            expect(signature.argumentDefinitions).toEqual([
                { name: "user", kind: ArgumentKind.Single, required: true, defaultValue: null, description: "The user id" },
                { name: "channel", kind: ArgumentKind.Single, required: false, defaultValue: "mail", description: null },
                { name: "attachments", kind: ArgumentKind.Array, required: false, defaultValue: null, description: null },
            ]);
            expect(signature.optionDefinitions).toEqual([
                { name: "queue", shortcut: "Q", takesValue: true, array: false, required: false, defaultValue: "default", description: null },
                { name: "force", shortcut: "f", takesValue: false, array: false, required: false, defaultValue: null, description: null },
                { name: "tag", shortcut: null, takesValue: true, array: true, required: false, defaultValue: null, description: null },
            ]);
        });

        test("the chained expression is the same signature instance — there is no build() step", () => {
            const start = defineSignature("build");
            const chained = start.argument("entry").flag("minify");

            expect(chained as unknown).toBe(start);
        });

        test("options and flags may still be declared after the array argument — only positionals are ordered", () => {
            const signature = defineSignature("cache:forget")
                .array("keys")
                .flag("quietly")
                .option("store");

            expect(signature.argumentDefinitions).toHaveLength(1);
            expect(signature.optionDefinitions.map((definition) => definition.name)).toEqual(["quietly", "store"]);
        });
    });

    describe("authoring errors — one pinned test per throw site", () => {
        test("a field declared twice is rejected by the shared-namespace duplicate check", () => {
            const error = captureSignatureError(() =>
                defineSignature("deploy").argument("target").argument("target")
            );

            expect(error.message).toContain("declares the field 'target' more than once");
        });

        test("an option reusing an argument's name is rejected — arguments and options share one namespace", () => {
            const error = captureSignatureError(() =>
                defineSignature("deploy").argument("target").option("target")
            );

            expect(error.message).toContain("declares the field 'target' more than once");
        });

        test("a flag reusing an option's name is rejected by the same duplicate check", () => {
            const error = captureSignatureError(() =>
                defineSignature("build").option("minify").flag("minify")
            );

            expect(error.message).toContain("declares the field 'minify' more than once");
        });

        test("every global flag name is reserved — help, quiet, no-interaction, verbose, ansi, no-ansi, version", () => {
            const reservedNames = ["help", "quiet", "no-interaction", "verbose", "ansi", "no-ansi", "version"];

            for (const reservedName of reservedNames)
            {
                const error = captureSignatureError(() => defineSignature("deploy").flag(reservedName));

                expect(error.message).toContain(`declares '${reservedName}', which is reserved by a global flag`);
            }
        });

        test("reserved global names are rejected for arguments too, not just options", () => {
            const error = captureSignatureError(() => defineSignature("deploy").argument("version"));

            expect(error.message).toContain("which is reserved by a global flag");
        });

        test("a multi-character shortcut is rejected by the one-character check", () => {
            const error = captureSignatureError(() =>
                defineSignature("build").flag("force", { shortcut: "fo" })
            );

            expect(error.message).toContain("shortcuts must be exactly one character");
        });

        test("every reserved global shortcut is rejected — -h, -q, -n, -v and -V", () => {
            const reservedShortcuts = ["h", "q", "n", "v", "V"];

            for (const reservedShortcut of reservedShortcuts)
            {
                const error = captureSignatureError(() =>
                    defineSignature("build").flag("custom", { shortcut: reservedShortcut })
                );

                expect(error.message).toContain(`shortcut '-${reservedShortcut}'`);
                expect(error.message).toContain("reserved by a global flag (-h, -q, -n, -v, -V)");
            }
        });

        test("two fields in one signature cannot share a shortcut", () => {
            const error = captureSignatureError(() =>
                defineSignature("build")
                    .option("format", { shortcut: "f" })
                    .flag("force", { shortcut: "f" })
            );

            expect(error.message).toContain("declares shortcut '-f' for both 'format' and 'force'");
        });

        test("separate signatures may reuse the same shortcut — the collision check is per signature", () => {
            const first = defineSignature("build").flag("force", { shortcut: "f" });
            const second = defineSignature("deploy").flag("fast", { shortcut: "f" });

            expect(first.optionDefinitions[0]?.shortcut).toBe("f");
            expect(second.optionDefinitions[0]?.shortcut).toBe("f");
        });

        test("a single argument declared after the array argument is rejected — the array must come last", () => {
            const error = captureSignatureError(() =>
                defineSignature("cache:forget").array("keys").argument("store")
            );

            expect(error.message).toContain("declares 'store' after the array argument 'keys'");
            expect(error.message).toContain("consumes every remaining positional");
        });

        test("a second array argument is rejected by the same declared-last guard — at most one array", () => {
            const error = captureSignatureError(() =>
                defineSignature("cache:forget").array("keys").array("tags")
            );

            expect(error.message).toContain("declares 'tags' after the array argument 'keys'");
            expect(error.message).toContain("consumes every remaining positional");
        });

        test("a required argument after an optional one is rejected by the positional-ordering guard", () => {
            const error = captureSignatureError(() =>
                defineSignature("deploy")
                    .argument("target", { default: "production" })
                    .argument("region")
            );

            expect(error.message).toContain("declares required argument 'region' after the optional argument 'target'");
            expect(error.message).toContain("Positional parsing cannot tell");
        });

        test("a required array argument after an optional one is rejected — and the message names the two shapes that actually work", () => {
            // `email:send [<channel>] <files...>` is a trap: positionals
            // fill in declaration order, so files could never be supplied
            // without channel — the "optional" argument would be
            // effectively mandatory. Reordering is not offered as a remedy
            // because the array must stay last.
            const error = captureSignatureError(() =>
                defineSignature("email:send")
                    .argument("channel", { default: "mail" })
                    .array("files")
            );

            expect(error.message).toContain(
                "declares the required array argument 'files' after the optional argument 'channel'"
            );
            expect(error.message).toContain("could never be supplied without 'channel'");
            expect(error.message).toContain("{ optional: true }");
            expect(error.message).toContain("make 'channel' required");
        });

        test("an optional array argument after an optional single argument is accepted — both omittable, no trap", () => {
            const signature = defineSignature("email:send")
                .argument("channel", { default: "mail" })
                .array("files", { optional: true });

            expect(signature.argumentDefinitions.map((definition) => definition.name)).toEqual(["channel", "files"]);
            expect(signature.argumentDefinitions[1]?.required).toBe(false);
        });

        test("a required array argument after a required single argument is accepted — the ordering guard only fires on the optional-then-required trap", () => {
            const signature = defineSignature("email:send")
                .argument("user")
                .array("files");

            expect(signature.argumentDefinitions.map((definition) => definition.name)).toEqual(["user", "files"]);
            expect(signature.argumentDefinitions[1]?.required).toBe(true);
        });
    });

    describe("adversarial names, shortcuts and descriptions", () => {
        test.each(["__proto__", "constructor", "prototype"])(
            "the prototype-member field name '%s' is rejected outright — and by the prototype-collision check, not the shape check",
            (prototypeMemberName) => {
                // Field names become record keys throughout the pipeline
                // (parsed values, prompt answers), so prototype-member
                // names are never valid — rejecting them at declaration
                // time removes the pollution hazard at its only entrance.
                const error = captureSignatureError(() =>
                    defineSignature("audit").argument(prototypeMemberName)
                );

                expect(error.message).toContain(`declares the field '${prototypeMemberName}'`);
                expect(error.message).toContain("collides with a JavaScript object prototype member");
            }
        );

        test("prototype-member names are rejected on every declaration method, not just argument()", () => {
            for (const declareField of [
                () => defineSignature("audit").array("__proto__"),
                () => defineSignature("audit").option("constructor"),
                () => defineSignature("audit").flag("prototype"),
            ])
            {
                expect(captureSignatureError(declareField).message).toContain(
                    "collides with a JavaScript object prototype member"
                );
            }
        });

        test.each(["", "--weird", "Foo", "dryRun", "user_id", "-lead", "trail-", "a--b", "9lives", "café"])(
            "the malformed field name '%s' is rejected by the kebab-case shape check",
            (malformedName) => {
                const error = captureSignatureError(() =>
                    defineSignature("probe").argument(malformedName)
                );

                expect(error.message).toContain("is not a valid field name");
                expect(error.message).toContain("kebab-case");
            }
        );

        test("kebab-case field names are the accepted declaration domain — single letters, digit runs and dashed runs all pass", () => {
            const signature = defineSignature("probe")
                .argument("v")
                .argument("utf8-mode")
                .option("dry-run")
                .flag("no-colour2");

            expect(signature.argumentDefinitions.map((definition) => definition.name)).toEqual(["v", "utf8-mode"]);
            expect(signature.optionDefinitions.map((definition) => definition.name)).toEqual(["dry-run", "no-colour2"]);
        });

        test("an empty-string shortcut is rejected by the one-character check, not silently dropped", () => {
            const error = captureSignatureError(() =>
                defineSignature("build").flag("force", { shortcut: "" })
            );

            expect(error.message).toContain("shortcuts must be exactly one character");
        });

        test("an astral-plane shortcut is rejected by the one-character check — length is UTF-16 code units", () => {
            // "\u{1F642}" (🙂) is one code point but two code units, so the
            // one-character guard measures it as length 2 and fails loud at
            // declaration time rather than producing an unparseable grammar.
            const error = captureSignatureError(() =>
                defineSignature("build").flag("happy", { shortcut: "\u{1F642}" })
            );

            expect(error.message).toContain("shortcuts must be exactly one character");
        });

        test("non-ASCII command names are rejected by the shape check — unicode belongs in descriptions, not the token", () => {
            const accentedError = captureSignatureError(() => defineSignature("café:brew"));

            expect(accentedError.message).toContain("Command name 'café:brew' is invalid");
            expect(accentedError.message).toContain("lowercase kebab-case segments joined by colons");

            // An emoji name trips the identical branch — the token is typed
            // at a shell and matched byte-exact, so it stays ASCII.
            const emojiError = captureSignatureError(() => defineSignature("deploy:\u{1F680}"));

            expect(emojiError.message).toContain("is invalid");
            expect(emojiError.message).toContain("lowercase kebab-case segments joined by colons");
        });

        test("unicode in descriptions and defaults passes through unharmed", () => {
            const description = "Déjà-vu 🚀 mode — naïve façade";
            const signature = defineSignature("deploy")
                .argument("target", { description: description, default: "prôd-🌍" });

            expect(signature.argumentDefinitions[0]?.description).toBe(description);
            expect(signature.argumentDefinitions[0]?.defaultValue).toBe("prôd-🌍");
        });
    });

    describe("InvalidSignatureDefinitionError — error family contract", () => {
        test("belongs to the ConsoleError family and carries its stable machine-readable code", () => {
            const error = captureSignatureError(() => defineSignature(""));

            expect(error).toBeInstanceOf(ConsoleError);
            expect(error.code).toBe("invalid-signature-definition");
            expect(InvalidSignatureDefinitionError.displayName).toBe("InvalidSignatureDefinitionError");
        });
    });
});
