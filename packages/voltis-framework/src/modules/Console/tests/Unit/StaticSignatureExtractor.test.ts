import { describe, expect, test } from "bun:test";

import { InvalidSignatureDefinitionError } from "@voltis/modules/Console/Errors/InvalidSignatureDefinitionError";
import type { CommandManifestCommand } from "@voltis/modules/Console/Manifest/CommandManifestEntry";
import { StaticSignatureExtractor } from "@voltis/modules/Console/Manifest/StaticSignatureExtractor";
import { ArgumentKind } from "@voltis/modules/Console/Signature/SignatureDefinitions";
import { ClassDefinitionExtractor } from "@voltis/modules/Container/MapCompilation/ClassDefinitionExtractor";
import { SourceFileParser } from "@voltis/modules/Container/MapCompilation/SourceFileParser";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";

const fixtureRelativePath = "modules/Email/Interface/Commands/SendEmailCommand.ts";

function extractCommands(
    sourceText: string,
    relativePath: string = fixtureRelativePath
): readonly CommandManifestCommand[]
{
    const parsedFile = new SourceFileParser().parse(`/virtual-app/${relativePath}`, relativePath, sourceText);
    const classDefinitions = new ClassDefinitionExtractor().extract(parsedFile.sourceFile);

    return new StaticSignatureExtractor().extract(parsedFile, classDefinitions);
}

/**
 * Runs extraction expecting the fail-loud path, and hands the caught
 * error back so each test can pin WHICH validation branch fired via
 * branch-unique message fragments.
 */
function extractionErrorFor(sourceText: string): InvalidSignatureDefinitionError
{
    try
    {
        extractCommands(sourceText);
    }
    catch (caughtError)
    {
        expect(caughtError).toBeInstanceOf(InvalidSignatureDefinitionError);

        return caughtError as InvalidSignatureDefinitionError;
    }

    throw new Error("Expected extraction to throw InvalidSignatureDefinitionError, but it completed without error.");
}

describe("StaticSignatureExtractor", () => {
    describe("full signature capture without executing the file", () => {
        test("captures every builder call in a defineSignature chain — names, kinds, defaults, shortcuts, descriptions, and array flags", () => {
            const source = `
import { Command, defineSignature } from "voltis/console";

export class SendEmailCommand extends Command
{
    public static readonly signature = defineSignature("email:send")
        .argument("user", { description: "The user id" })
        .argument("channel", { default: "smtp", description: "Delivery channel" })
        .array("attachments", { optional: true, description: "Extra file paths" })
        .option("queue", { shortcut: "Q", description: "Queue name", default: "transactional" })
        .option("tag", { array: true })
        .option("from", { optional: false, description: "Sender address" })
        .flag("force", { shortcut: "f", description: "Skip confirmation" });

    public static readonly description = "Sends an email to a user";
    public static readonly promptForMissingInput = true;
}
`;

            const commands = extractCommands(source);

            expect(commands).toHaveLength(1);

            const command = commands[0] as CommandManifestCommand;

            expect(command.commandName).toBe("email:send");
            expect(command.description).toBe("Sends an email to a user");
            expect(command.promptForMissingInput).toBe(true);
            expect(command.className).toBe("SendEmailCommand");
            expect(command.classKey).toBe(`${fixtureRelativePath}#SendEmailCommand`);
            expect(command.exportKind).toBe(ClassExportKind.NAMED);
            expect(command.registryNamedExportIdentifier).toBe("SendEmailCommand");

            expect(command.signature.arguments).toEqual([
                {
                    name: "user",
                    kind: ArgumentKind.Single,
                    required: true,
                    defaultValue: null,
                    description: "The user id",
                },
                {
                    name: "channel",
                    kind: ArgumentKind.Single,
                    required: false,
                    defaultValue: "smtp",
                    description: "Delivery channel",
                },
                {
                    name: "attachments",
                    kind: ArgumentKind.Array,
                    required: false,
                    defaultValue: null,
                    description: "Extra file paths",
                },
            ]);

            expect(command.signature.options).toEqual([
                {
                    name: "queue",
                    shortcut: "Q",
                    takesValue: true,
                    array: false,
                    required: false,
                    defaultValue: "transactional",
                    description: "Queue name",
                },
                {
                    name: "tag",
                    shortcut: null,
                    takesValue: true,
                    array: true,
                    required: true,
                    defaultValue: null,
                    description: null,
                },
                {
                    name: "from",
                    shortcut: null,
                    takesValue: true,
                    array: false,
                    required: true,
                    defaultValue: null,
                    description: "Sender address",
                },
                {
                    name: "force",
                    shortcut: "f",
                    takesValue: false,
                    array: false,
                    required: false,
                    defaultValue: null,
                    description: "Skip confirmation",
                },
            ]);
        });

        test("a bare defineSignature call with no builder methods yields an empty grammar", () => {
            const source = `
export class PingCommand
{
    public static readonly signature = defineSignature("ping");
}
`;

            const commands = extractCommands(source);

            expect(commands).toHaveLength(1);
            expect(commands[0]?.commandName).toBe("ping");
            expect(commands[0]?.signature.arguments).toEqual([]);
            expect(commands[0]?.signature.options).toEqual([]);
        });

        test("a no-substitution template literal is accepted as the command name", () => {
            const source = `
export class ClearCacheCommand
{
    public static readonly signature = defineSignature(\`cache:clear\`);
}
`;

            const commands = extractCommands(source);

            expect(commands).toHaveLength(1);
            expect(commands[0]?.commandName).toBe("cache:clear");
        });

        test("a command name containing an emoji is rejected at extraction — the builder's ASCII kebab-and-colons rule replays here", () => {
            const source = `
export class LaunchCommand
{
    public static readonly signature = defineSignature("deploy:\u{1F680}");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("Command name 'deploy:\u{1F680}' is invalid");
            expect(error.message).toContain("lowercase kebab-case segments joined by colons");
        });
    });

    describe("static description and promptForMissingInput statics", () => {
        test("a missing description static is captured as null and a missing promptForMissingInput defaults to false", () => {
            const source = `
export class BareCommand
{
    public static readonly signature = defineSignature("bare:run");
}
`;

            const commands = extractCommands(source);

            expect(commands[0]?.description).toBeNull();
            expect(commands[0]?.promptForMissingInput).toBe(false);
        });

        test("a computed (non-literal) description static fails the compile — a silent null would vanish from help without a trace", () => {
            const source = `
function describeCommand(): string
{
    return "computed";
}

export class ComputedDescriptionCommand
{
    public static readonly signature = defineSignature("computed:describe");
    public static readonly description = describeCommand();
}
`;

            const extractionError = extractionErrorFor(source);

            expect(extractionError.message).toContain("ComputedDescriptionCommand");
            expect(extractionError.message).toContain("the 'description' static must be a literal string, or omitted");
        });

        test("a non-literal promptForMissingInput static fails the compile — recording false would silently switch prompting off", () => {
            const source = `
const shouldPrompt = true;

export class ComputedPromptCommand
{
    public static readonly signature = defineSignature("computed:prompt");
    public static readonly promptForMissingInput = shouldPrompt;
}
`;

            const extractionError = extractionErrorFor(source);

            expect(extractionError.message).toContain("ComputedPromptCommand");
            expect(extractionError.message).toContain(
                "the 'promptForMissingInput' static must be the literal true or false, or omitted"
            );
        });
    });

    describe("export forms", () => {
        test("a detached `export { X }` statement is recognised as a named export", () => {
            const source = `
class SyncCommand
{
    public static readonly signature = defineSignature("data:sync");
}

export { SyncCommand };
`;

            const commands = extractCommands(source);

            expect(commands[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(commands[0]?.registryNamedExportIdentifier).toBe("SyncCommand");
        });

        test("`export { X as Y }` records the exported alias as the registry identifier", () => {
            const source = `
class SyncCommandDefinition
{
    public static readonly signature = defineSignature("data:sync");
}

export { SyncCommandDefinition as SyncCommand };
`;

            const commands = extractCommands(source);

            expect(commands[0]?.className).toBe("SyncCommandDefinition");
            expect(commands[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(commands[0]?.registryNamedExportIdentifier).toBe("SyncCommand");
        });

        test("`export const Alias = ClassName` (the definition-class escape hatch) is recognised as a named export", () => {
            const source = `
class DeployCommandDefinition
{
    public static readonly signature = defineSignature("deploy:run");
}

export const DeployCommand = DeployCommandDefinition;
`;

            const commands = extractCommands(source);

            expect(commands[0]?.className).toBe("DeployCommandDefinition");
            expect(commands[0]?.exportKind).toBe(ClassExportKind.NAMED);
            expect(commands[0]?.registryNamedExportIdentifier).toBe("DeployCommand");
        });

        test("`export default class` is recognised with the default export kind", () => {
            const source = `
export default class ImportCalendarCommand
{
    public static readonly signature = defineSignature("calendar:import");
}
`;

            const commands = extractCommands(source);

            expect(commands[0]?.exportKind).toBe(ClassExportKind.DEFAULT);
        });
    });

    describe("classes that are not commands are ignored", () => {
        test("a class without a static signature property is not a command", () => {
            const source = `
export class InvoiceFormatter
{
    public format(): string
    {
        return "invoice";
    }
}
`;

            expect(extractCommands(source)).toEqual([]);
        });

        test("a file mixing a helper class and a command class extracts only the command", () => {
            const source = `
class ReportBuilder
{
    public build(): string
    {
        return "report";
    }
}

export class SendReportCommand
{
    public static readonly signature = defineSignature("reports:send");
}
`;

            const commands = extractCommands(source);

            expect(commands).toHaveLength(1);
            expect(commands[0]?.className).toBe("SendReportCommand");
        });

        test("two command classes in one file are both extracted, in declaration order", () => {
            const source = `
export class WarmCacheCommand
{
    public static readonly signature = defineSignature("cache:warm");
}

export class ClearCacheCommand
{
    public static readonly signature = defineSignature("cache:clear");
}
`;

            const commands = extractCommands(source);

            expect(commands.map((command) => command.commandName)).toEqual(["cache:warm", "cache:clear"]);
        });

        test("an instance-level (non-static) signature property does not make the class a command", () => {
            const source = `
export class NotACommand
{
    public readonly signature = defineSignature("not:static");
}
`;

            expect(extractCommands(source)).toEqual([]);
        });

        test("a static signature declaration with a type annotation but no initialiser is ignored", () => {
            const source = `
export class UninitialisedCommand
{
    public static signature: CommandSignature;
}
`;

            expect(extractCommands(source)).toEqual([]);
        });

        test("a file with no classes at all yields no commands", () => {
            const source = `
export const commandNames = ["a", "b"];
`;

            expect(extractCommands(source)).toEqual([]);
        });
    });

    describe("literal-only declarations — each computed shape fails loud naming the file and class", () => {
        test("a variable as the command name is rejected by the literal-value check", () => {
            const source = `
const commandName = "email:send";

export class VariableNameCommand
{
    public static readonly signature = defineSignature(commandName);
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("VariableNameCommand");
            expect(error.message).toContain(fixtureRelativePath);
            expect(error.message).toContain(
                "'defineSignature' must be a string or boolean literal — computed values cannot be read statically"
            );
        });

        test("a template literal with interpolation as a field name is rejected by the literal-value check", () => {
            const source = `
const channel = "smtp";

export class InterpolatedNameCommand
{
    public static readonly signature = defineSignature("email:send").argument(\`user-\${channel}\`);
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("InterpolatedNameCommand");
            expect(error.message).toContain(fixtureRelativePath);
            expect(error.message).toContain(
                "'argument' must be a string or boolean literal — computed values cannot be read statically"
            );
        });

        test("a spread argument in a builder call is rejected by the literal-value check", () => {
            const source = `
const flagNames = ["force"] as const;

export class SpreadCommand
{
    public static readonly signature = defineSignature("spread:run").flag(...flagNames);
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("SpreadCommand");
            expect(error.message).toContain(fixtureRelativePath);
            expect(error.message).toContain(
                "'flag' must be a string or boolean literal — computed values cannot be read statically"
            );
        });

        test("a computed call result as an option value is rejected by the literal-value check, naming the exact property", () => {
            const source = `
function pickShortcut(): string
{
    return "s";
}

export class ComputedShortcutCommand
{
    public static readonly signature = defineSignature("computed:shortcut")
        .flag("skip", { shortcut: pickShortcut() });
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("ComputedShortcutCommand");
            expect(error.message).toContain(fixtureRelativePath);
            expect(error.message).toContain(
                "'flag.shortcut' must be a string or boolean literal — computed values cannot be read statically"
            );
        });

        test("an imported constant as an option default is rejected by the literal-value check", () => {
            const source = `
import { DEFAULT_QUEUE } from "@modules/Email/constants";

export class ImportedDefaultCommand
{
    public static readonly signature = defineSignature("email:send")
        .option("queue", { default: DEFAULT_QUEUE });
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("ImportedDefaultCommand");
            expect(error.message).toContain(fixtureRelativePath);
            expect(error.message).toContain(
                "'option.default' must be a string or boolean literal — computed values cannot be read statically"
            );
        });

        test("a boolean literal where a string name is expected is rejected by the string-literal check, not the computed-value check", () => {
            const source = `
export class BooleanNameCommand
{
    public static readonly signature = defineSignature("boolean:name").argument(true);
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("BooleanNameCommand");
            expect(error.message).toContain("'argument(...)' expects a string literal");
        });
    });

    describe("declaration shape errors — chain and options structure", () => {
        test("a signature static that is not a call chain at all is rejected by the chain-shape check", () => {
            const source = `
export class PlainStringSignatureCommand
{
    public static readonly signature = "email:send";
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("PlainStringSignatureCommand");
            expect(error.message).toContain("no intermediate expressions");
        });

        test("a chain rooted at a different identifier is rejected by the defineSignature-root check", () => {
            const source = `
export class WrongRootCommand
{
    public static readonly signature = buildCommand("email:send").flag("force");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("WrongRootCommand");
            expect(error.message).toContain("must be a defineSignature(");
        });

        test("an unknown builder method in the chain is rejected naming the method and the allowed set", () => {
            const source = `
export class UnknownMethodCommand
{
    public static readonly signature = defineSignature("email:send").retry("3");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("UnknownMethodCommand");
            expect(error.message).toContain("'.retry(...)' is not a signature builder method");
            expect(error.message).toContain("expected argument, array, flag, or option");
        });

        test("a builder call missing its name argument is rejected by the missing-argument check", () => {
            const source = `
export class MissingNameCommand
{
    public static readonly signature = defineSignature("email:send").flag();
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("MissingNameCommand");
            expect(error.message).toContain("'flag(...)' is missing its name argument");
        });

        test("options passed as a variable rather than an inline object literal are rejected", () => {
            const source = `
const flagOptions = { shortcut: "f" };

export class VariableOptionsCommand
{
    public static readonly signature = defineSignature("email:send").flag("force", flagOptions);
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("VariableOptionsCommand");
            expect(error.message).toContain("'.flag(...)' options must be an inline object literal");
        });

        test("a shorthand property in the options object is rejected by the plain-property check", () => {
            const source = `
const shortcut = "f";

export class ShorthandPropertyCommand
{
    public static readonly signature = defineSignature("email:send").flag("force", { shortcut });
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("ShorthandPropertyCommand");
            expect(error.message).toContain("options must use plain literal 'key: value' properties");
        });

        test("an options key the builder method does not accept is rejected naming the key and the allowed keys", () => {
            const source = `
export class DisallowedKeyCommand
{
    public static readonly signature = defineSignature("email:send").flag("force", { default: "yes" });
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("DisallowedKeyCommand");
            expect(error.message).toContain("'.flag(...)' does not accept the option 'default'");
            expect(error.message).toContain("allowed: shortcut, description");
        });

        test("a '__proto__' options key is rejected by the allowed-key check, so extracted options can never be prototype-polluted", () => {
            const source = `
export class ProtoKeyCommand
{
    public static readonly signature = defineSignature("email:send").flag("force", { __proto__: true });
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("ProtoKeyCommand");
            expect(error.message).toContain("does not accept the option '__proto__'");
        });
    });

    describe("builder rules replay at extraction time with the runtime error messages", () => {
        test("a duplicate field name surfaces the builder's one-namespace rule", () => {
            const source = `
export class DuplicateFieldCommand
{
    public static readonly signature = defineSignature("email:send").flag("force").flag("force");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("declares the field 'force' more than once");
        });

        test("a required argument declared after an optional one surfaces the builder's positional-ordering rule", () => {
            const source = `
export class BadOrderingCommand
{
    public static readonly signature = defineSignature("copy:files")
        .argument("source", { default: "./src" })
        .argument("target");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("declares required argument 'target' after the optional argument 'source'");
        });

        test("a prototype-member field name surfaces the builder's prototype-collision rule — the manifest path inherits the gate", () => {
            // Field names in a static signature reach the same builder via
            // replay, so a '__proto__' argument can never enter the
            // manifest — the declaration-time rejection covers commands
            // that are only ever seen by the AST extractor too.
            const source = `
export class PrototypeFieldCommand
{
    public static readonly signature = defineSignature("audit:run").argument("__proto__");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("collides with a JavaScript object prototype member");
        });

        test("a malformed field name surfaces the builder's kebab-case shape rule at extraction time", () => {
            const source = `
export class MalformedFieldCommand
{
    public static readonly signature = defineSignature("audit:run").option("--weird");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("is not a valid field name");
            expect(error.message).toContain("kebab-case");
        });

        test("a required array argument after an optional one surfaces the builder's array-ordering rule", () => {
            const source = `
export class BadArrayOrderingCommand
{
    public static readonly signature = defineSignature("email:send")
        .argument("channel", { default: "mail" })
        .array("files");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain(
                "declares the required array argument 'files' after the optional argument 'channel'"
            );
            expect(error.message).toContain("{ optional: true }");
        });

        test("a shortcut reserved by a global flag surfaces the builder's reserved-shortcut rule", () => {
            const source = `
export class ReservedShortcutCommand
{
    public static readonly signature = defineSignature("email:send").flag("hurry", { shortcut: "h" });
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("reserved by a global flag");
        });

        test("an empty command name surfaces the builder's non-empty-token rule", () => {
            const source = `
export class EmptyNameCommand
{
    public static readonly signature = defineSignature("");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("Command name '' is invalid");
            expect(error.message).toContain("lowercase kebab-case segments joined by colons");
        });

        test("a command name containing whitespace surfaces the builder's command-name shape rule", () => {
            const source = `
export class WhitespaceNameCommand
{
    public static readonly signature = defineSignature("bad name");
}
`;

            const error = extractionErrorFor(source);

            expect(error.message).toContain("Command name 'bad name' is invalid");
            expect(error.message).toContain("lowercase kebab-case segments joined by colons");
        });
    });

    describe("non-exported command classes fail loud", () => {
        test("a command class with no export path throws naming the class, the file, and the export requirement", () => {
            const source = `
class HiddenCommand
{
    public static readonly signature = defineSignature("hidden:run");
}
`;

            const error = extractionErrorFor(source);

            expect(error.code).toBe("invalid-signature-definition");
            expect(error.message).toContain("Command class 'HiddenCommand'");
            expect(error.message).toContain(fixtureRelativePath);
            expect(error.message).toContain("is not exported");
        });

        test("a non-exported class WITHOUT a signature static stays invisible — the export rule only applies to commands", () => {
            const source = `
class PrivateHelper
{
    public help(): string
    {
        return "help";
    }
}

export class ListHelpersCommand
{
    public static readonly signature = defineSignature("helpers:list");
}
`;

            const commands = extractCommands(source);

            expect(commands).toHaveLength(1);
            expect(commands[0]?.className).toBe("ListHelpersCommand");
        });
    });
});
