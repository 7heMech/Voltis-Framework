import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { GeneratorTargetExistsError } from "@voltis/modules/Console/Errors/GeneratorTargetExistsError";
import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { NonInteractivePromptError } from "@voltis/modules/Console/Errors/NonInteractivePromptError";
import { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";
import { CommandCreateCommand } from "@voltis/modules/Console/Generators/CommandCreateCommand";
import { ControllerCreateCommand } from "@voltis/modules/Console/Generators/ControllerCreateCommand";
import { FacadeCreateCommand } from "@voltis/modules/Console/Generators/FacadeCreateCommand";
import type { Generator } from "@voltis/modules/Console/Generators/Generator";
import { MiddlewareCreateCommand } from "@voltis/modules/Console/Generators/MiddlewareCreateCommand";
import { RepositoryCreateCommand } from "@voltis/modules/Console/Generators/RepositoryCreateCommand";
import { ResourceCreateCommand } from "@voltis/modules/Console/Generators/ResourceCreateCommand";
import { RequestCreateCommand } from "@voltis/modules/Console/Generators/RequestCreateCommand";
import { TableCreateCommand } from "@voltis/modules/Console/Generators/TableCreateCommand";
import { Input } from "@voltis/modules/Console/Input/Input";
import { SignalTrapRegistry } from "@voltis/modules/Console/Invocation/SignalTrapRegistry";
import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { ControlCharacterSanitiser } from "@voltis/modules/Console/Io/ControlCharacterSanitiser";
import type { ConsoleTask } from "@voltis/modules/Console/Io/TaskList";
import * as consoleBarrel from "@voltis/modules/Console/main";
import type { ParsedArgumentValues } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import type { AnyCommandSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ArgumentKind } from "@voltis/modules/Console/Signature/SignatureDefinitions";
import { TemporaryDiskCasing } from "@voltis/modules/Testing/Internal/Fixtures/TemporaryDiskCasing";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import { GeneratedStubTypeChecker } from "@voltis/modules/Testing/Internal/TypeScript/GeneratedStubTypeChecker";

const slowTest = test.skipIf(slowTestsEnabled() === false);

// Two files whose names differ only in case can sit side by side on a case-sensitive disk only.
const caseSensitiveDiskTest = test.skipIf(TemporaryDiskCasing.matchesNamesCaseInsensitively());

type GeneratorClass = (new () => Generator) & { readonly signature: AnyCommandSignature };

type SuggestCall = {
    readonly question: string;
    readonly suggestions: readonly string[];
};

/**
 * Captures the exact `ConsoleIo` surface `Generator.handle()` drives:
 * the tasks pipeline, the success/comment write verbs, the next-step
 * command hint, the interactive/suggest prompt pair, and the sanitise
 * boundary — the real sanitiser, so a hostile value is stripped
 * exactly as the terminal would see it.
 */
class FakeConsoleIo
{
    public interactive: boolean = false;
    public suggestAnswer: string | null = null;

    public readonly startedTaskTitles: string[] = [];
    public readonly successLines: string[] = [];
    public readonly commentLines: string[] = [];
    public readonly commandHints: string[] = [];
    public readonly commandHintLeads: Array<string | undefined> = [];
    public readonly suggestCalls: SuggestCall[] = [];

    /** Mirrors TaskList silent-mode semantics: steps run in declared order and the first failure propagates unchanged. */
    public async tasks(taskSequence: readonly ConsoleTask[]): Promise<void>
    {
        for (const consoleTask of taskSequence)
        {
            this.startedTaskTitles.push(consoleTask.title);
            await consoleTask.task();
        }
    }

    public sanitise(untrustedText: string): string
    {
        return ControlCharacterSanitiser.sanitise(untrustedText);
    }

    public success(message: string): void
    {
        this.successLines.push(message);
    }

    public comment(message: string): void
    {
        this.commentLines.push(message);
    }

    public commandHint(command: string | readonly string[], options?: { readonly lead?: string }): void
    {
        const commands = typeof command === "string" ? [command] : command;
        this.commandHints.push(...commands);
        this.commandHintLeads.push(options?.lead);
    }

    public async suggest(question: string, suggestions: readonly string[]): Promise<string>
    {
        this.suggestCalls.push({ question: question, suggestions: suggestions });

        if (this.suggestAnswer === null)
        {
            throw new Error("FakeConsoleIo.suggest called without a configured answer.");
        }

        return this.suggestAnswer;
    }
}

let tempBasePath: string;

beforeEach(async () => {
    tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-generators-"));
});

afterEach(async () => {
    await rm(tempBasePath, { recursive: true, force: true });
});

async function writeFixtureFile(absolutePath: string, contents: string): Promise<void>
{
    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/** Shapes the temp dir as a real userland app root: package.json + bootstrap/App.ts + modules/<PascalCase>/. */
async function shapeAsVoltisApp(moduleNames: readonly string[]): Promise<void>
{
    await writeFixtureFile(joinPath(tempBasePath, "package.json"), "{ \"name\": \"fixture-app\" }\n");
    await writeFixtureFile(joinPath(tempBasePath, "bootstrap", "App.ts"), "export const app = true;\n");

    for (const moduleName of moduleNames)
    {
        await mkdir(joinPath(tempBasePath, "modules", moduleName), { recursive: true });
    }
}

async function runGenerator(
    generatorClass: GeneratorClass,
    values: ParsedArgumentValues,
    io: FakeConsoleIo = new FakeConsoleIo()
): Promise<number>
{
    const command = new generatorClass();
    const input = new Input({ signature: generatorClass.signature, values: values });

    const commandContext = new CommandContext({
        commandName: generatorClass.signature.commandName,
        basePath: tempBasePath,
        input: input,
        io: io as unknown as ConsoleIo,
        application: null,
        signalTrapRegistry: new SignalTrapRegistry(),
    });

    // The invoker assigns these protected fields after construction;
    // driving handle() directly means doing that assignment here.
    Object.assign(command, { io: io as unknown as ConsoleIo, context: commandContext });

    const exitCode = await command.handle(input);

    return exitCode ?? 0;
}

async function runGeneratorExpectingError<ErrorType extends Error>(
    generatorClass: GeneratorClass,
    values: ParsedArgumentValues,
    errorClass: abstract new (...constructorArguments: never[]) => ErrorType,
    io: FakeConsoleIo = new FakeConsoleIo()
): Promise<ErrorType>
{
    try
    {
        await runGenerator(generatorClass, values, io);
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(errorClass);

        return error as ErrorType;
    }

    throw new Error(`Expected ${generatorClass.signature.commandName} to throw, but it returned normally.`);
}

async function readGeneratedFile(relativePath: string): Promise<string>
{
    return readFile(joinPath(tempBasePath, relativePath), "utf-8");
}

/**
 * Whether a DIRECTORY under the app root exists — the "no write
 * happened" pin for a refusal that must fire before the directories
 * task. Deliberately `existsSync` rather than `Bun.file(...).exists()`:
 * `Bun.file` answers for regular files only and reports `false` for an
 * existing directory, so a directory pin through it could never fail.
 */
function directoryExists(relativePath: string): boolean
{
    return existsSync(joinPath(tempBasePath, relativePath));
}

/**
 * A generated file must PARSE as TypeScript — the fast per-case syntax
 * guard. This is deliberately not a type check (`Bun.Transpiler` strips
 * types without validating them): the type-level contracts every stub
 * rests on are pinned by the slow-gated compile suite at the bottom of
 * this file, which runs the real `tsc` through
 * {@link GeneratedStubTypeChecker}.
 */
function expectParsesAsTypeScript(source: string): void
{
    const transpiler = new Bun.Transpiler({ loader: "ts" });

    expect(() => transpiler.transformSync(source)).not.toThrow();
}

/** The custom generator's stub: a domain exception, an artefact the framework's generators do not scaffold. */
const domainExceptionStub: string = `import { DomainException } from 'voltis/exceptions';

export class {{ className }} extends DomainException
{
    public static readonly displayName: string = '{{ className }}';

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = '{{ className }}';
    }
}
`;

/**
 * A custom generator written only against `voltis/console`'s exports,
 * the way an app writes one: it overrides `deriveClassName()` to
 * refuse the one name that would shadow its own base class, and
 * `nextStepsLead()` because its steps are instructions rather than
 * shell commands.
 */
class DomainExceptionCreateCommand extends consoleBarrel.Generator
{
    public static override readonly displayName: string = "DomainExceptionCreateCommand";

    public static readonly signature = consoleBarrel.defineSignature("app:create-exception")
        .argument("name", { description: "The exception name (e.g. InsufficientStock)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a domain exception class.";

    protected artefactLabel(): string
    {
        return "Domain exception";
    }

    protected classNameSuffix(): string
    {
        return "Exception";
    }

    protected targetDirectory(): readonly string[]
    {
        return ["Domain", "Exceptions"];
    }

    protected stubTemplate(_rawInputValues: consoleBarrel.ParsedArgumentValues): string
    {
        return domainExceptionStub;
    }

    protected override deriveClassName(rawName: string): string
    {
        const className = super.deriveClassName(rawName);

        if (className === "DomainException")
        {
            throw new consoleBarrel.InvalidGeneratorNameError(rawName, {
                guidance:
                    `'${rawName}' would name the class DomainException, the base it extends. ` +
                    "Name the rule that was broken (e.g. 'InsufficientStock').",
            });
        }

        return className;
    }

    protected override nextStepsLead(): string
    {
        return "Next steps:";
    }

    protected override nextSteps(className: string): readonly string[]
    {
        return [
            `Throw ${className} from the aggregate whose rule it guards`,
            "Map it to a response where the interface layer handles exceptions",
        ];
    }
}

/** The same generator with a target directory that climbs out of `modules/`. */
class EscapingDomainExceptionCreateCommand extends DomainExceptionCreateCommand
{
    protected override targetDirectory(): readonly string[]
    {
        return ["..", "..", "config"];
    }
}

/** The same generator with a stub token its `stubTokens()` never supplies. */
class UnrenderableDomainExceptionCreateCommand extends DomainExceptionCreateCommand
{
    protected override stubTemplate(): string
    {
        return `${domainExceptionStub}// Raised for {{ ticketReference }}\n`;
    }
}

describe("create:* generator commands", () => {
    describe("create:command", () => {
        test("writes the command class into the module's Interface/Commands/ with the module-prefixed command name", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(CommandCreateCommand, { name: "send-emails", module: "Billing" }, io);

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Commands/SendEmailsCommand.ts");

            expect(generated).toContain("export class SendEmailsCommand extends ConsoleCommand");
            // The framework names a command in its messages through its own
            // displayName, which a minified build keeps when it renames the class.
            expect(generated).toContain("    public static override readonly displayName: string = 'SendEmailsCommand';");
            expect(generated).toContain("import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';");
            expect(generated).toContain("import { defineSignature, type Input } from 'voltis/console';");
            expect(generated).toContain("defineSignature('billing:send-emails')");
            expect(generated).toContain("public async handle(input: Input<typeof SendEmailsCommand.signature>): Promise<number>");
            expectParsesAsTypeScript(generated);

            expect(io.successLines.some((line) => line.includes("modules/Billing/Interface/Commands/SendEmailsCommand.ts"))).toBe(true);
            expect(io.commandHints).toEqual(["bun voltis billing:send-emails"]);
        });

        test("--shared targets shared/Interface/Commands/ with no module prefix on the command name — even in an app with no modules", async () => {
            await shapeAsVoltisApp([]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(CommandCreateCommand, { name: "audit-log", shared: true }, io);

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("shared/Interface/Commands/AuditLogCommand.ts");

            expect(generated).toContain("export class AuditLogCommand extends ConsoleCommand");
            expect(generated).toContain("defineSignature('audit-log')");
            expectParsesAsTypeScript(generated);

            expect(io.commandHints).toEqual(["bun voltis audit-log"]);
        });
    });

    describe("create:controller", () => {
        test("writes the definition-class + bindController pair into Interface/Controllers/ and hints at route registration under an instructions lead", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(ControllerCreateCommand, { name: "link", module: "Billing" }, io);

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Controllers/LinkController.ts");

            expect(generated).toContain("import { Context, Controller, HttpResponse, bindController } from 'voltis/http';");
            expect(generated).toContain("export class LinkControllerDefinition extends Controller");
            // Named in messages as the bound reference routes use, never the
            // definition class's own name.
            expect(generated).toContain("    public static readonly displayName: string = 'LinkController';");
            expect(generated).toContain("export const LinkController = bindController(LinkControllerDefinition);");
            expectParsesAsTypeScript(generated);

            expect(io.commandHints).toEqual(["Register a route for LinkController in modules/Billing/Interface/Routes/"]);
            // An instruction, never pasted into a shell — so not under the
            // default `Next, run:` lead.
            expect(io.commandHintLeads).toEqual(["Next steps:"]);
        });

        test("a --shared flag is ignored by generators without shared-target support — the file still lands in the module", async () => {
            await shapeAsVoltisApp(["Billing"]);

            await runGenerator(ControllerCreateCommand, { name: "link", module: "Billing", shared: true });

            expect(await Bun.file(joinPath(tempBasePath, "modules/Billing/Interface/Controllers/LinkController.ts")).exists()).toBe(true);
            expect(await Bun.file(joinPath(tempBasePath, "shared/Interface/Controllers/LinkController.ts")).exists()).toBe(false);
        });
    });

    describe("create:middleware", () => {
        test("writes the middleware class into Interface/Middleware/ with no next-step hint", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(MiddlewareCreateCommand, { name: "audit", module: "Billing" }, io);

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Middleware/AuditMiddleware.ts");

            expect(generated).toContain("import { Middleware } from 'voltis/http';");
            expect(generated).toContain("export class AuditMiddleware extends Middleware");
            expect(generated).toContain("public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>");
            expectParsesAsTypeScript(generated);

            expect(io.commandHints).toEqual([]);
        });
    });

    describe("create:request", () => {
        test("writes the RequestValidation class into Interface/Requests/", async () => {
            await shapeAsVoltisApp(["Billing"]);

            const exitCode = await runGenerator(RequestCreateCommand, { name: "create-user", module: "Billing" });

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Requests/CreateUserRequest.ts");

            expect(generated).toContain("import { RequestValidation, v } from 'voltis/validation';");
            expect(generated).toContain("export class CreateUserRequest extends RequestValidation");
            expect(generated).toContain("return v.schema({");
            expectParsesAsTypeScript(generated);
        });
    });

    describe("create:facade", () => {
        test("writes a slot-backed abstract facade into the module's Interface/Facades/ with a namespaced slot key and both next-step hints", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(FacadeCreateCommand, { name: "cart", module: "Billing" }, io);

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Facades/Cart.ts");

            expect(generated).toContain("import { GlobalServiceSlot, Lifetime } from 'voltis/container';");
            expect(generated).toContain("export abstract class Cart");
            expect(generated).toContain("public static readonly displayName: string = 'Cart';");
            // The declared-lifetime marker is the single source of truth,
            // fed into forFacade so marker and slot kind can never drift.
            expect(generated).toContain("public static readonly lifetime = Lifetime.SINGLETON;");
            expect(generated).toContain("lifetime: Cart.lifetime,");
            // forFacade derives the slot key / label / boot hint from the
            // two emitted names — no raw wiring strings in userland code.
            expect(generated).toContain("GlobalServiceSlot.forFacade<CartService>({");
            expect(generated).toContain("facadeName: 'Cart'");
            expect(generated).toContain("module: 'Billing'");
            expect(generated).not.toContain("slotKey:");
            expect(generated).not.toContain("bootHint:");
            // `object` is the widest placeholder the slot's non-nullable
            // ServiceType constraint accepts — `unknown` would not compile.
            expect(generated).toContain("type CartService = object;");
            // Without --helper the file exports the class only.
            expect(generated).not.toContain("export function cart");
            expectParsesAsTypeScript(generated);

            expect(io.successLines.some((line) => line.includes("modules/Billing/Interface/Facades/Cart.ts"))).toBe(true);
            expect(io.commandHints).toEqual([
                "Replace the CartService TODO alias with your real service import",
                "Bind it in modules/Billing/BillingModule.ts boot(): Cart.bind(await container.resolve(...))",
            ]);
        });

        test("--helper co-exports the camelCase helper twin delegating through current() — multi-word names camel-case at the first character only", async () => {
            await shapeAsVoltisApp(["Billing"]);

            const exitCode = await runGenerator(FacadeCreateCommand, { name: "cart-totals", module: "Billing", helper: true });

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Facades/CartTotals.ts");

            expect(generated).toContain("export abstract class CartTotals");
            expect(generated).toContain("export function cartTotals(): CartTotalsService");
            expect(generated).toContain("return CartTotals.current();");
            expect(generated).toContain("facadeName: 'CartTotals'");
            expectParsesAsTypeScript(generated);
        });

        test("the emitted module literal is the module directory's name verbatim — PascalCase in, PascalCase out, normalisation left to forFacade", async () => {
            // Regression: a generation-time pre-pass once rewrote the
            // module segment (lowercase mash, later kebab), so generated
            // files and the docs' hand-written convention taught
            // different spellings for the same module. The emitted
            // literal now carries the directory name exactly, and
            // kebab-casing into the slot key happens in ONE place —
            // GlobalServiceSlot.forFacade — for both.
            await shapeAsVoltisApp(["UserAccounts"]);

            const exitCode = await runGenerator(FacadeCreateCommand, { name: "cart", module: "UserAccounts" });

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/UserAccounts/Interface/Facades/Cart.ts");

            expect(generated).toContain("module: 'UserAccounts'");
            expect(generated).not.toContain("module: 'user-accounts'");
            expectParsesAsTypeScript(generated);
        });

        test("a module directory containing a single quote is escaped so the emitted literal still parses", async () => {
            // Directory names are membership-checked, never shaped — a
            // quote in one must not emit a stub that cannot compile.
            await shapeAsVoltisApp(["O'Brien"]);

            const exitCode = await runGenerator(FacadeCreateCommand, { name: "cart", module: "O'Brien" });

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/O'Brien/Interface/Facades/Cart.ts");

            expect(generated).toContain("module: 'O\\'Brien'");
            expectParsesAsTypeScript(generated);
        });

        test("--shared targets shared/Interface/Facades/ with the literal shared slot-key segment — even in an app with no modules", async () => {
            await shapeAsVoltisApp([]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(FacadeCreateCommand, { name: "cart", shared: true }, io);

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("shared/Interface/Facades/Cart.ts");

            expect(generated).toContain("export abstract class Cart");
            expect(generated).toContain("module: 'shared'");
            expectParsesAsTypeScript(generated);

            expect(io.commandHints).toEqual([
                "Replace the CartService TODO alias with your real service import",
                "Bind it in shared/SharedModule.ts boot(): Cart.bind(await container.resolve(...))",
            ]);
            // Wiring instructions, not runnable commands — the lead must
            // never read as an invitation to paste them into a shell.
            expect(io.commandHintLeads).toEqual(["Next steps:"]);
        });

        test("--request-scoped emits the recipe facade — RequestScopedServiceSlot, the validated marker, the two-argument bind, and an async current()", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(
                FacadeCreateCommand,
                { name: "cart", module: "Billing", "request-scoped": true },
                io
            );

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Facades/Cart.ts");

            expect(generated).toContain("import { Lifetime, RequestScopedServiceSlot } from 'voltis/container';");
            expect(generated).toContain("import type { ServiceContainer, ServiceToken } from 'voltis/container';");
            expect(generated).toContain("export abstract class Cart");
            expect(generated).toContain("public static readonly lifetime = Lifetime.REQUEST_SCOPED;");
            expect(generated).toContain("RequestScopedServiceSlot.forFacade<CartService>({");
            expect(generated).toContain("lifetime: Cart.lifetime,");
            // The recipe bind: a token plus the container to resolve it
            // through — never a pre-built instance.
            expect(generated).toContain(
                "public static bind(serviceToken: ServiceToken<CartService>, container: ServiceContainer): void"
            );
            // Resolution is per call through the active frame, so the read
            // surface is async by nature.
            expect(generated).toContain("public static async current(): Promise<CartService>");
            expect(generated).not.toContain("GlobalServiceSlot");
            expect(generated).not.toContain("slotKey:");
            expect(generated).not.toContain("bootHint:");
            expect(generated).not.toContain("export function cart");
            expectParsesAsTypeScript(generated);

            expect(io.commandHints).toEqual([
                "Replace the CartService TODO alias with your real service import",
                "Register it request-scoped in modules/Billing/BillingModule.ts register(): container.requestScoped(CartService, CartService)",
                "Bind the facade in modules/Billing/BillingModule.ts boot(): Cart.bind(CartService, container)",
            ]);
        });

        test("--request-scoped --helper emits the async helper twin delegating through current()", async () => {
            await shapeAsVoltisApp(["Billing"]);

            const exitCode = await runGenerator(FacadeCreateCommand, {
                name: "cart-totals",
                module: "Billing",
                "request-scoped": true,
                helper: true,
            });

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Facades/CartTotals.ts");

            expect(generated).toContain("export abstract class CartTotals");
            expect(generated).toContain("export async function cartTotals(): Promise<CartTotalsService>");
            expect(generated).toContain("return CartTotals.current();");
            expectParsesAsTypeScript(generated);
        });

        test("--shared --request-scoped combines both branches — shared slot segment and shared-tree wording in all three hints", async () => {
            await shapeAsVoltisApp([]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(
                FacadeCreateCommand,
                { name: "cart", shared: true, "request-scoped": true },
                io
            );

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("shared/Interface/Facades/Cart.ts");

            expect(generated).toContain("module: 'shared'");
            expect(generated).toContain("public static readonly lifetime = Lifetime.REQUEST_SCOPED;");
            expectParsesAsTypeScript(generated);

            expect(io.commandHints).toEqual([
                "Replace the CartService TODO alias with your real service import",
                "Register it request-scoped in shared/SharedModule.ts register(): container.requestScoped(CartService, CartService)",
                "Bind the facade in shared/SharedModule.ts boot(): Cart.bind(CartService, container)",
            ]);
        });
    });

    describe("create:table", () => {
        const schemaDirectory = "modules/Billing/Infrastructure/Persistence/Schema";

        describe("command metadata and signature", () => {
            test("carries an explicit displayName and the one-line description the command list renders", () => {
                expect(TableCreateCommand.displayName).toBe("TableCreateCommand");
                expect(TableCreateCommand.description).toBe(
                    "Generate a table() declaration file under Infrastructure/Persistence/Schema/."
                );
            });

            test("the signature is create:table with one required name argument", () => {
                expect(TableCreateCommand.signature.commandName).toBe("create:table");
                expect(TableCreateCommand.signature.argumentDefinitions).toEqual([
                    {
                        name: "name",
                        kind: ArgumentKind.Single,
                        required: true,
                        defaultValue: null,
                        description: "The table name in any separator style (users, CalendarEvents, calendar-events)",
                    },
                ]);
            });

            test("the signature declares the valued --module option with the -m shortcut and the shared, uuid and force flags — in that order, nothing else", () => {
                expect(TableCreateCommand.signature.optionDefinitions).toEqual([
                    {
                        name: "module",
                        shortcut: "m",
                        takesValue: true,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Target module (prompted when omitted)",
                    },
                    {
                        name: "shared",
                        shortcut: null,
                        takesValue: false,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Target shared/Infrastructure/Persistence/Schema/ instead of a module",
                    },
                    {
                        name: "uuid",
                        shortcut: null,
                        takesValue: false,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Declare a uuid primary key (uuidPrimaryKey()) instead of idPrimaryKey()",
                    },
                    {
                        name: "force",
                        shortcut: null,
                        takesValue: false,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Overwrite the file if it already exists",
                    },
                ]);
            });
        });

        test("writes the table() declaration into the module's Infrastructure/Persistence/Schema/ as <Name>Table.ts exporting a camelCase const over the snake_case SQL name", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(TableCreateCommand, { name: "users", module: "Billing" }, io);

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile(`${schemaDirectory}/UsersTable.ts`);

            expect(generated).toContain("import { idPrimaryKey, table, timestamps } from 'voltis/database';");
            expect(generated).toContain(" * The users table as the query builder types it — a");
            expect(generated).toContain("export const users = table('users', {");
            expect(generated).toContain("    id: idPrimaryKey(),");
            expect(generated).toContain("    // TODO: declare the table's columns.");
            expect(generated).toContain("    ...timestamps(),");
            // The timestamps() pair is stamped by every write only once the
            // table's option says so, and the stub says so.
            expect(generated).toContain("}, { timestamps: true });");
            // Every token the stub carries is rendered; the base's
            // `className` token is simply unused by this stub — the
            // renderer refuses only MISSING tokens, never surplus ones —
            // so the class-style file name never leaks into the source.
            expect(generated).not.toContain("{{");
            expect(generated).not.toContain("UsersTable");
            expectParsesAsTypeScript(generated);

            expect(io.startedTaskTitles).toEqual(["Creating directories", `Writing ${schemaDirectory}/UsersTable.ts`]);
            expect(io.successLines).toEqual([`Table created: ${schemaDirectory}/UsersTable.ts`]);
        });

        test("the next-steps block is a lead of instructions, not runnable commands — the columns TODO, the import path of the const, and the schema:validate check", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            await runGenerator(TableCreateCommand, { name: "users", module: "Billing" }, io);

            expect(io.commandHintLeads).toEqual(["Next steps:"]);
            expect(io.commandHints).toEqual([
                "Declare the table's columns in the generated file",
                "Import it where it is queried: import { users } from '@modules/Billing/Infrastructure/Persistence/Schema/UsersTable'",
                "Check the declarations together: bun voltis schema:validate",
            ]);
        });

        test.each(["CalendarEvents", "calendar-events"])(
            "a multi-word name in any separator style (%j) writes CalendarEventsTable.ts declaring calendarEvents over the snake_case 'calendar_events'",
            async (rawName) => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(TableCreateCommand, { name: rawName, module: "Billing" })).toBe(0);

                const generated = await readGeneratedFile(`${schemaDirectory}/CalendarEventsTable.ts`);

                expect(generated).toContain("export const calendarEvents = table('calendar_events', {");
                expect(generated).toContain(" * The calendar_events table");
                expectParsesAsTypeScript(generated);
            }
        );

        test.each(["Users_Table", "UsersTable"])(
            "a name already carrying the Table suffix (%j) is not doubled — the file is UsersTable.ts and the declaration is users over 'users'",
            async (rawName) => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(TableCreateCommand, { name: rawName, module: "Billing" })).toBe(0);

                const generated = await readGeneratedFile(`${schemaDirectory}/UsersTable.ts`);

                expect(generated).toContain("export const users = table('users', {");
                expect(generated).not.toContain("UsersTableTable");
                expect(await Bun.file(joinPath(tempBasePath, `${schemaDirectory}/UsersTableTable.ts`)).exists()).toBe(false);
            }
        );

        test("--uuid swaps the key line and the import to uuidPrimaryKey() with no idPrimaryKey anywhere in the file", async () => {
            await shapeAsVoltisApp(["Billing"]);

            expect(await runGenerator(TableCreateCommand, { name: "audit-log", module: "Billing", uuid: true })).toBe(0);

            const generated = await readGeneratedFile(`${schemaDirectory}/AuditLogTable.ts`);

            expect(generated).toContain("import { table, timestamps, uuidPrimaryKey } from 'voltis/database';");
            expect(generated).toContain("export const auditLog = table('audit_log', {");
            expect(generated).toContain("    id: uuidPrimaryKey(),");
            expect(generated).toContain("    ...timestamps(),");
            expect(generated).toContain("}, { timestamps: true });");
            // `uuidPrimaryKey` ends in the letters `idPrimaryKey`, so the
            // absence of the identity helper is a whole-word check.
            expect(generated).not.toMatch(/\bidPrimaryKey\b/);
            expectParsesAsTypeScript(generated);
        });

        test("the --uuid check is a strict boolean — the string 'true' selects the identity-key stub", async () => {
            await shapeAsVoltisApp(["Billing"]);

            expect(await runGenerator(TableCreateCommand, { name: "audit-log", module: "Billing", uuid: "true" })).toBe(0);

            const generated = await readGeneratedFile(`${schemaDirectory}/AuditLogTable.ts`);

            expect(generated).toContain("import { idPrimaryKey, table, timestamps } from 'voltis/database';");
            expect(generated).toContain("    id: idPrimaryKey(),");
            expect(generated).not.toContain("uuidPrimaryKey");
        });

        test("--shared targets shared/Infrastructure/Persistence/Schema/ and hints the @shared import path — even in an app with no modules", async () => {
            await shapeAsVoltisApp([]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(TableCreateCommand, { name: "audit-log", shared: true }, io);

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("shared/Infrastructure/Persistence/Schema/AuditLogTable.ts");

            expect(generated).toContain("export const auditLog = table('audit_log', {");
            expectParsesAsTypeScript(generated);

            expect(io.successLines).toEqual(["Table created: shared/Infrastructure/Persistence/Schema/AuditLogTable.ts"]);
            expect(io.commandHints).toEqual([
                "Declare the table's columns in the generated file",
                "Import it where it is queried: import { auditLog } from '@shared/Infrastructure/Persistence/Schema/AuditLogTable'",
                "Check the declarations together: bun voltis schema:validate",
            ]);
        });

        test("a leading acronym is lowered as one word for the const — HTTPLog declares httpLog over 'http_log' in HTTPLogTable.ts", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            expect(await runGenerator(TableCreateCommand, { name: "HTTPLog", module: "Billing" }, io)).toBe(0);

            const generated = await readGeneratedFile(`${schemaDirectory}/HTTPLogTable.ts`);

            expect(generated).toContain("export const httpLog = table('http_log', {");
            expect(generated).toContain(" * The http_log table");
            expect(generated).not.toContain("hTTPLog");
            expectParsesAsTypeScript(generated);

            expect(io.commandHints).toContain(
                "Import it where it is queried: import { httpLog } from '@modules/Billing/Infrastructure/Persistence/Schema/HTTPLogTable'"
            );
        });

        test.each([
            ["class", "class"],
            ["Timestamps", "timestamps"],
            ["id-primary-key", "idPrimaryKey"],
            ["uuid-primary-key", "uuidPrimaryKey"],
            ["Default", "default"],
            ["Enum", "enum"],
            ["Await", "await"],
            ["NULL", "null"],
        ])(
            "a name whose const would be a reserved word or a stub import (%j → %j) is refused by InvalidGeneratorNameError before any task starts",
            async (rawName, refusedConstName) => {
                await shapeAsVoltisApp(["Billing"]);
                const io = new FakeConsoleIo();

                const error = await runGeneratorExpectingError(
                    TableCreateCommand,
                    { name: rawName, module: "Billing" },
                    InvalidGeneratorNameError,
                    io
                );

                expect(error.code).toBe("invalid-generator-name");
                expect(error.message).toContain(`Cannot derive a class name from '${rawName}'.`);
                expect(error.message).toContain(`'${rawName}' would export the declaration as '${refusedConstName}', `);
                expect(error.message).toContain("which is a reserved word or one of the identifiers the generated file imports.");
                expect(error.message).toContain("Name the table itself (e.g. 'Classes' or 'ClassRooms').");
                expect(io.startedTaskTitles).toEqual([]);
                expect(directoryExists("modules/Billing/Infrastructure")).toBe(false);
            }
        );

        test.each(["table", "Table"])(
            "the bare artefact word (%j) is refused by the base suffix guard, never by the const-name guard — nothing remains once the suffix is applied",
            async (rawName) => {
                await shapeAsVoltisApp(["Billing"]);
                const io = new FakeConsoleIo();

                const error = await runGeneratorExpectingError(
                    TableCreateCommand,
                    { name: rawName, module: "Billing" },
                    InvalidGeneratorNameError,
                    io
                );

                expect(error.message).toContain(
                    `'${rawName}' names only the artefact type — nothing remains once the 'Table' suffix is applied.`
                );
                expect(error.message).not.toContain("would export the declaration");
                expect(io.startedTaskTitles).toEqual([]);
            }
        );

        test.each([
            ["Classes", "classes", "classes"],
            ["ClassRooms", "classRooms", "class_rooms"],
            ["Tables", "tables", "tables"],
            ["TableTop", "tableTop", "table_top"],
            ["Null2", "null2", "null2"],
        ])(
            "a name that merely contains a refused word (%j) is accepted — the const %j is bindable and the table is %j",
            async (rawName, constName, tableName) => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(TableCreateCommand, { name: rawName, module: "Billing" })).toBe(0);

                const generated = await readGeneratedFile(`${schemaDirectory}/${rawName}Table.ts`);

                expect(generated).toContain(`export const ${constName} = table('${tableName}', {`);
                expectParsesAsTypeScript(generated);
            }
        );

        test("with exactly one module and no --module, the table lands in it and the generator says so", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            expect(await runGenerator(TableCreateCommand, { name: "users" }, io)).toBe(0);

            expect(io.commentLines).toContain("Targeting the only module: Billing");
            expect(await Bun.file(joinPath(tempBasePath, `${schemaDirectory}/UsersTable.ts`)).exists()).toBe(true);
        });

        test("with several modules, no --module, and a non-interactive session, the table generator demands --module via NonInteractivePromptError", async () => {
            await shapeAsVoltisApp(["Billing", "Crm"]);
            const io = new FakeConsoleIo();
            io.interactive = false;

            const error = await runGeneratorExpectingError(TableCreateCommand, { name: "users" }, NonInteractivePromptError, io);

            expect(error.code).toBe("non-interactive-prompt");
            expect(error.message).toContain("Cannot prompt for '--module' while running non-interactively.");
            expect(io.startedTaskTitles).toEqual([]);
        });

        test("an existing <Name>Table.ts without --force throws GeneratorTargetExistsError naming the schema path and leaves the file untouched", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const existingContents = "// hand-written declaration — must survive\n";
            const targetRelativePath = `${schemaDirectory}/UsersTable.ts`;
            await writeFixtureFile(joinPath(tempBasePath, targetRelativePath), existingContents);

            const error = await runGeneratorExpectingError(
                TableCreateCommand,
                { name: "users", module: "Billing" },
                GeneratorTargetExistsError
            );

            expect(error.code).toBe("generator-target-exists");
            expect(error.targetPath).toBe(targetRelativePath);
            expect(error.message).toContain("already exists. Pass --force to overwrite it.");
            expect(await readGeneratedFile(targetRelativePath)).toBe(existingContents);
        });

        test("a module directory carrying a terminal escape is written under its raw name while every echoed line carries the stripped name", async () => {
            // The escape is spelled as an escape sequence so the file stays
            // plain text; the charCodeAt pin guards the byte against drift.
            const controlByteModuleName = "Bil\x1b[31ming";

            expect(controlByteModuleName.charCodeAt(3)).toBe(0x1b);

            await shapeAsVoltisApp([controlByteModuleName]);
            const io = new FakeConsoleIo();

            expect(await runGenerator(TableCreateCommand, { name: "users" }, io)).toBe(0);

            const rawSchemaDirectory = `modules/${controlByteModuleName}/Infrastructure/Persistence/Schema`;
            const strippedSchemaDirectory = "modules/Bil[31ming/Infrastructure/Persistence/Schema";

            expect(await Bun.file(joinPath(tempBasePath, `${rawSchemaDirectory}/UsersTable.ts`)).exists()).toBe(true);

            expect(io.commentLines).toEqual(["Targeting the only module: Bil[31ming"]);
            expect(io.startedTaskTitles).toEqual(["Creating directories", `Writing ${strippedSchemaDirectory}/UsersTable.ts`]);
            expect(io.successLines).toEqual([`Table created: ${strippedSchemaDirectory}/UsersTable.ts`]);
            expect(io.commandHints).toEqual([
                "Declare the table's columns in the generated file",
                "Import it where it is queried: import { users } from '@modules/Bil[31ming/Infrastructure/Persistence/Schema/UsersTable'",
                "Check the declarations together: bun voltis schema:validate",
            ]);

            const everyEchoedLine = [...io.commentLines, ...io.startedTaskTitles, ...io.successLines, ...io.commandHints];

            for (const echoedLine of everyEchoedLine)
            {
                expect(echoedLine).not.toContain("\x1b");
            }
        });

        test("a --module value carrying a terminal escape that matches no module fails with the value AND the available-module list stripped", async () => {
            const controlByteModuleName = "Bil\x1b[31ming";
            const ghostModuleName = "Gho\x1b[31mst";

            expect(controlByteModuleName.charCodeAt(3)).toBe(0x1b);
            expect(ghostModuleName.charCodeAt(3)).toBe(0x1b);

            await shapeAsVoltisApp([controlByteModuleName]);

            const error = await runGeneratorExpectingError(
                TableCreateCommand,
                { name: "users", module: ghostModuleName },
                CommandFailedError
            );

            expect(error.exitCode).toBe(1);
            expect(error.message).toContain("Module 'Gho[31mst' does not exist under modules/.");
            expect(error.message).toContain("Available modules: Bil[31ming.");
            expect(error.message).not.toContain("\x1b");
        });
    });

    describe("create:repository", () => {
        const persistenceDirectory = "modules/Billing/Infrastructure/Persistence";

        describe("command metadata and signature", () => {
            test("carries an explicit displayName and the one-line description the command list renders", () => {
                expect(RepositoryCreateCommand.displayName).toBe("RepositoryCreateCommand");
                expect(RepositoryCreateCommand.description).toBe("Generate a table or aggregate repository under Infrastructure/Persistence/.");
            });

            test("the signature is create:repository with one required name argument", () => {
                expect(RepositoryCreateCommand.signature.commandName).toBe("create:repository");
                expect(RepositoryCreateCommand.signature.argumentDefinitions).toEqual([
                    {
                        name: "name",
                        kind: ArgumentKind.Single,
                        required: true,
                        defaultValue: null,
                        description: "The repository name in any separator style (Tag, TagRepository, calendar-event)",
                    },
                ]);
            });

            test("the signature declares the valued --module and --table options with the -m and -t shortcuts and the shared, aggregate and force flags — in that order, nothing else", () => {
                expect(RepositoryCreateCommand.signature.optionDefinitions).toEqual([
                    {
                        name: "module",
                        shortcut: "m",
                        takesValue: true,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Target module (prompted when omitted)",
                    },
                    {
                        name: "table",
                        shortcut: "t",
                        takesValue: true,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "The table it persists, as create:table was given it (tags, CalendarEvents)",
                    },
                    {
                        name: "shared",
                        shortcut: null,
                        takesValue: false,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Target shared/Infrastructure/Persistence/ instead of a module",
                    },
                    {
                        name: "aggregate",
                        shortcut: null,
                        takesValue: false,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Generate an aggregate repository, mapping rows to the root named after it",
                    },
                    {
                        name: "force",
                        shortcut: null,
                        takesValue: false,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Overwrite the file if it already exists",
                    },
                ]);
            });
        });

        test("with --table, writes <Name>Repository.ts into the module's Infrastructure/Persistence/ over the shared TableRepository base, importing the table's declaration from Schema/", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(
                RepositoryCreateCommand,
                { name: "calendar-event", module: "Billing", table: "calendar-events" },
                io
            );

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile(`${persistenceDirectory}/CalendarEventRepository.ts`);

            expect(generated).toContain("import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';");
            expect(generated).toContain(
                "import { calendarEvents } from '@modules/Billing/Infrastructure/Persistence/Schema/CalendarEventsTable';"
            );
            expect(generated).toContain(" * The calendar_events table's repository: it finds the table's rows as");
            expect(generated).toContain("export class CalendarEventRepository extends TableRepository<typeof calendarEvents>");
            expect(generated).toContain("    public static override readonly displayName: string = 'CalendarEventRepository';");
            expect(generated).toContain("    protected readonly table = calendarEvents;");
            // The promotion steps name the same declaration the class does.
            expect(generated).toContain(" *   1. extend AggregateRepository<typeof calendarEvents, Root> from");
            expect(generated).not.toContain("TODO");
            expect(generated).not.toContain("{{");
            expectParsesAsTypeScript(generated);

            expect(io.startedTaskTitles).toEqual([
                "Creating directories",
                `Writing ${persistenceDirectory}/CalendarEventRepository.ts`,
            ]);
            expect(io.successLines).toEqual([`Repository created: ${persistenceDirectory}/CalendarEventRepository.ts`]);
        });

        test.each([
            ["calendar-events", "CalendarEventsTable", "calendarEvents"],
            ["calendar_events", "CalendarEventsTable", "calendarEvents"],
            ["HTTPLog", "HTTPLogTable", "httpLog"],
            ["UsersTable", "UsersTable", "users"],
        ])(
            "--table %j imports the very file and const create:table writes for that name — %s exporting %s",
            async (rawTableName, tableFileName, exportName) => {
                // The two generators name a declaration by one rule, so a
                // repository given the name its table was created with
                // imports that declaration exactly as it was written.
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(TableCreateCommand, { name: rawTableName, module: "Billing" })).toBe(0);
                expect(await runGenerator(RepositoryCreateCommand, { name: "entry", module: "Billing", table: rawTableName })).toBe(0);

                const declaration = await readGeneratedFile(`${persistenceDirectory}/Schema/${tableFileName}.ts`);
                const repository = await readGeneratedFile(`${persistenceDirectory}/EntryRepository.ts`);

                expect(declaration).toContain(`export const ${exportName} = table(`);
                expect(repository).toContain(
                    `import { ${exportName} } from '@modules/Billing/Infrastructure/Persistence/Schema/${tableFileName}';`
                );
                expect(repository).toContain(`export class EntryRepository extends TableRepository<typeof ${exportName}>`);
            }
        );

        test("without --table, the stub names a placeholder table under a TODO to import it, and imports nothing but the base", async () => {
            await shapeAsVoltisApp(["Billing"]);

            expect(await runGenerator(RepositoryCreateCommand, { name: "tag", module: "Billing" })).toBe(0);

            const generated = await readGeneratedFile(`${persistenceDirectory}/TagRepository.ts`);

            expect(generated).toContain("import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';");
            expect(generated).toContain("// TODO: import the table this repository persists from its declaration");
            expect(generated).toContain("// with --table=<table name>, which writes both.");
            expect(generated).toContain(" * A table repository: it finds the table's rows as tracked objects, and");
            expect(generated).toContain("export class TagRepository extends TableRepository<typeof table>");
            expect(generated).toContain("    protected readonly table = table;");
            // The table's import is what the TODO asks for, so the base's
            // is the file's only import line.
            expect(generated.match(/^import /gm)).toHaveLength(1);
            expect(generated).not.toContain("{{");
            expectParsesAsTypeScript(generated);
        });

        test("the next steps are instructions, not runnable commands — with --table over a declaration that exists, injecting the repository and committing what it stages", async () => {
            await shapeAsVoltisApp(["Billing"]);
            expect(await runGenerator(TableCreateCommand, { name: "calendar-events", module: "Billing" })).toBe(0);
            const io = new FakeConsoleIo();

            await runGenerator(RepositoryCreateCommand, { name: "calendar-event", module: "Billing", table: "calendar-events" }, io);

            expect(io.commandHintLeads).toEqual(["Next steps:"]);
            expect(io.commandHints).toEqual([
                "Inject it where its rows are read or written: constructor(private readonly repository: CalendarEventRepository)",
                "Stage what changes with stage() or remove(), then write it with this.commit()",
            ]);
        });

        test("--table over a declaration that does not exist yet leads the next steps with the create:table command that writes it", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            await runGenerator(RepositoryCreateCommand, { name: "calendar-event", module: "Billing", table: "calendar-events" }, io);

            expect(io.commandHintLeads).toEqual(["Next steps:"]);
            expect(io.commandHints).toEqual([
                "Create the declaration it imports, which does not exist yet: bun voltis create:table CalendarEvents -m Billing",
                "Inject it where its rows are read or written: constructor(private readonly repository: CalendarEventRepository)",
                "Stage what changes with stage() or remove(), then write it with this.commit()",
            ]);
        });

        test("--shared with a --table value cased differently from the shared tree's declaration is refused before anything is written, naming the shared file and the casing to pass", async () => {
            await shapeAsVoltisApp([]);
            expect(await runGenerator(TableCreateCommand, { name: "posts", shared: true })).toBe(0);
            const io = new FakeConsoleIo();

            const error = await runGeneratorExpectingError(
                RepositoryCreateCommand,
                { name: "post", shared: true, table: "POSTS" },
                CommandFailedError,
                io
            );

            expect(error.exitCode).toBe(1);
            expect(error.message).toBe(
                "A declaration already exists as 'shared/Infrastructure/Persistence/Schema/PostsTable.ts', " +
                "but --table=POSTS names POSTSTable.ts, a different file on a case-sensitive disk. " +
                "Pass --table=Posts to import the existing declaration."
            );
            expect(io.startedTaskTitles).toEqual([]);
            expect(existsSync(joinPath(tempBasePath, "shared/Infrastructure/Persistence/PostRepository.ts"))).toBe(false);
        });

        test("--shared over a missing declaration prints the create:table command for the shared tree", async () => {
            await shapeAsVoltisApp([]);
            const io = new FakeConsoleIo();

            await runGenerator(RepositoryCreateCommand, { name: "audit-entry", shared: true, table: "audit-log" }, io);

            expect(io.commandHints[0]).toBe(
                "Create the declaration it imports, which does not exist yet: bun voltis create:table AuditLog --shared"
            );
        });

        test("without --table, the next steps lead with importing the table the generated file's TODO names", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            await runGenerator(RepositoryCreateCommand, { name: "tag", module: "Billing" }, io);

            expect(io.commandHintLeads).toEqual(["Next steps:"]);
            expect(io.commandHints).toEqual([
                "Import the table it persists, where the generated file's TODO says",
                "Inject it where its rows are read or written: constructor(private readonly repository: TagRepository)",
                "Stage what changes with stage() or remove(), then write it with this.commit()",
            ]);
        });

        test("--shared targets shared/Infrastructure/Persistence/ and imports the table from the shared Schema/ — even in an app with no modules", async () => {
            await shapeAsVoltisApp([]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(
                RepositoryCreateCommand,
                { name: "audit-entry", shared: true, table: "audit-log" },
                io
            );

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile("shared/Infrastructure/Persistence/AuditEntryRepository.ts");

            expect(generated).toContain("import { auditLog } from '@shared/Infrastructure/Persistence/Schema/AuditLogTable';");
            expect(generated).not.toContain("@modules/");
            expectParsesAsTypeScript(generated);
            expect(io.successLines).toEqual(["Repository created: shared/Infrastructure/Persistence/AuditEntryRepository.ts"]);
        });

        test("with exactly one module and no --module, the repository lands in it and imports the table from that module's Schema/", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            expect(await runGenerator(RepositoryCreateCommand, { name: "tag", table: "tags" }, io)).toBe(0);

            expect(io.commentLines).toContain("Targeting the only module: Billing");
            expect(await readGeneratedFile(`${persistenceDirectory}/TagRepository.ts`)).toContain(
                "import { tags } from '@modules/Billing/Infrastructure/Persistence/Schema/TagsTable';"
            );
        });

        test("a module directory containing a single quote is escaped in the import specifier, so the emitted import still parses", async () => {
            // Directory names are only membership-checked, never shaped —
            // a quote in one must not end the specifier's literal early.
            await shapeAsVoltisApp(["O'Brien"]);

            expect(await runGenerator(RepositoryCreateCommand, { name: "tag", module: "O'Brien", table: "tags" })).toBe(0);

            const generated = await readGeneratedFile("modules/O'Brien/Infrastructure/Persistence/TagRepository.ts");

            expect(generated).toContain("import { tags } from '@modules/O\\'Brien/Infrastructure/Persistence/Schema/TagsTable';");
            expectParsesAsTypeScript(generated);
        });

        test.each(["TagRepository", "tag_repository", "tag-repository"])(
            "a name already carrying the Repository suffix (%j) is not doubled — the file is TagRepository.ts",
            async (rawName) => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(RepositoryCreateCommand, { name: rawName, module: "Billing", table: "tags" })).toBe(0);

                const generated = await readGeneratedFile(`${persistenceDirectory}/TagRepository.ts`);

                expect(generated).toContain("export class TagRepository extends TableRepository<typeof tags>");
                expect(generated).not.toContain("TagRepositoryRepository");
            }
        );

        test.each([
            ["TableRepository", "TableRepository"],
            ["table", "TableRepository"],
            ["AggregateRepository", "AggregateRepository"],
            ["aggregate", "AggregateRepository"],
        ])(
            "a name that would make the class a shared repository base (%j → %s) is refused by InvalidGeneratorNameError before any task starts",
            async (rawName, refusedClassName) => {
                await shapeAsVoltisApp(["Billing"]);
                const io = new FakeConsoleIo();

                const error = await runGeneratorExpectingError(
                    RepositoryCreateCommand,
                    { name: rawName, module: "Billing" },
                    InvalidGeneratorNameError,
                    io
                );

                expect(error.code).toBe("invalid-generator-name");
                expect(error.message).toContain(`'${rawName}' would name the class ${refusedClassName}, a base every repository extends.`);
                expect(error.message).toContain("Name the repository after what it persists (e.g. 'Tag' becomes TagRepository).");
                expect(io.startedTaskTitles).toEqual([]);
                expect(directoryExists("modules/Billing/Infrastructure")).toBe(false);
            }
        );

        test("--shared --force cannot replace the app's shared TableRepository base — the name is refused before the write, and the base survives byte for byte", async () => {
            await shapeAsVoltisApp([]);
            const sharedBasePath = "shared/Infrastructure/Persistence/TableRepository.ts";
            const sharedBase = "// the app's shared base — must survive\n";
            await writeFixtureFile(joinPath(tempBasePath, sharedBasePath), sharedBase);
            const io = new FakeConsoleIo();

            await runGeneratorExpectingError(
                RepositoryCreateCommand,
                { name: "table-repository", shared: true, force: true },
                InvalidGeneratorNameError,
                io
            );

            expect(io.startedTaskTitles).toEqual([]);
            expect(await readGeneratedFile(sharedBasePath)).toBe(sharedBase);
        });

        test.each(["repository", "Repository"])(
            "the bare artefact word (%j) is refused by the base suffix guard — nothing remains once the suffix is applied",
            async (rawName) => {
                await shapeAsVoltisApp(["Billing"]);

                const error = await runGeneratorExpectingError(
                    RepositoryCreateCommand,
                    { name: rawName, module: "Billing" },
                    InvalidGeneratorNameError
                );

                expect(error.message).toContain(
                    `'${rawName}' names only the artefact type — nothing remains once the 'Repository' suffix is applied.`
                );
                expect(error.message).not.toContain("a base every repository extends");
            }
        );

        describe("--aggregate", () => {
            const rootsDirectory = "modules/Billing/Domain/Entities";

            test("writes an AggregateRepository over the table, mapping rows to the root named after the repository, imported from the module's Domain/Entities/", async () => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(
                    RepositoryCreateCommand,
                    { name: "calendar-event", module: "Billing", table: "calendar-events", aggregate: true }
                )).toBe(0);

                const generated = await readGeneratedFile(`${persistenceDirectory}/CalendarEventRepository.ts`);

                expect(generated).toContain(
                    "import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';"
                );
                expect(generated).toContain(
                    "import { calendarEvents } from '@modules/Billing/Infrastructure/Persistence/Schema/CalendarEventsTable';"
                );
                expect(generated).toContain("import type { CalendarEvent } from '@modules/Billing/Domain/Entities/CalendarEvent';");
                expect(generated).toContain("import type { InferInsert, InferRow } from 'voltis/database';");
                expect(generated).toContain(" * The calendar_events table's aggregate repository: it finds the table's");
                expect(generated).toContain(" * rows as CalendarEvent roots, mapped by toDomain() and back by toRow(),");
                expect(generated).toContain(
                    "export class CalendarEventRepository extends AggregateRepository<typeof calendarEvents, CalendarEvent>"
                );
                expect(generated).toContain("    public static override readonly displayName: string = 'CalendarEventRepository';");
                expect(generated).toContain("    protected readonly table = calendarEvents;");
                expect(generated).toContain("    protected toDomain(_row: InferRow<typeof calendarEvents>): CalendarEvent");
                expect(generated).toContain("    protected toRow(_root: CalendarEvent): InferInsert<typeof calendarEvents>");
                expect(generated).toContain("        // TODO: rebuild the root from its row, through its reconstitute() factory.");
                expect(generated).toContain("        // TODO: return the root's fields under the row's property names.");
                // A table repository's base is not imported beside it.
                expect(generated).not.toContain("TableRepository");
                expect(generated).not.toContain("{{");
                expectParsesAsTypeScript(generated);
            });

            test("without --table, the aggregate stub names the placeholder table under the same TODO, and still imports its root", async () => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(RepositoryCreateCommand, { name: "order", module: "Billing", aggregate: true })).toBe(0);

                const generated = await readGeneratedFile(`${persistenceDirectory}/OrderRepository.ts`);

                expect(generated).toContain("import type { Order } from '@modules/Billing/Domain/Entities/Order';");
                expect(generated).toContain("// TODO: import the table this repository persists from its declaration");
                expect(generated).toContain(" * An aggregate repository: it finds the table's rows as Order");
                expect(generated).toContain("export class OrderRepository extends AggregateRepository<typeof table, Order>");
                expect(generated).toContain("    protected readonly table = table;");
                expect(generated.match(/^import /gm)).toHaveLength(3);
                expect(generated).not.toContain("{{");
                expectParsesAsTypeScript(generated);
            });

            test("the --aggregate check is a strict boolean — the string 'true' writes a table repository", async () => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(RepositoryCreateCommand, { name: "tag", module: "Billing", table: "tags", aggregate: "true" })).toBe(0);

                const generated = await readGeneratedFile(`${persistenceDirectory}/TagRepository.ts`);

                expect(generated).toContain("export class TagRepository extends TableRepository<typeof tags>");
                expect(generated).not.toContain("import { AggregateRepository }");
            });

            test("with the declaration and the root both present, the next steps are the mapping, then the contract its handlers inject — declared in Application/Contracts/, bound and injected — and committing", async () => {
                await shapeAsVoltisApp(["Billing"]);
                expect(await runGenerator(TableCreateCommand, { name: "orders", module: "Billing" })).toBe(0);
                await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/Order.ts`), "export class Order {}\n");
                const io = new FakeConsoleIo();

                await runGenerator(RepositoryCreateCommand, { name: "order", module: "Billing", table: "orders", aggregate: true }, io);

                expect(io.commandHintLeads).toEqual(["Next steps:"]);
                expect(io.commandHints).toEqual([
                    "Map each row to its root and back in toDomain() and toRow(), where the generated file's TODOs say",
                    "Declare the contract its handlers inject, which does not exist yet: modules/Billing/Application/Contracts/OrderRepositoryInterface.ts, " +
                        "where OrderRepositoryInterface extends AggregateRepositoryContract<Order> from 'voltis/application', and OrderRepository implements it",
                    "Bind the contract to the repository in the module's service provider: container.bind('OrderRepositoryInterface', OrderRepository)",
                    "Inject the contract where its roots are loaded and changed: constructor(private readonly repository: OrderRepositoryInterface)",
                    "Stage what changes with stage() or remove(), then write it with this.commit()",
                ]);
            });

            test("with the contract present too, the next steps skip declaring it, and still bind it and inject it rather than the repository class", async () => {
                await shapeAsVoltisApp(["Billing"]);
                expect(await runGenerator(TableCreateCommand, { name: "orders", module: "Billing" })).toBe(0);
                await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/Order.ts`), "export class Order {}\n");
                await writeFixtureFile(
                    joinPath(tempBasePath, "modules/Billing/Application/Contracts/OrderRepositoryInterface.ts"),
                    "export interface OrderRepositoryInterface {}\n"
                );
                const io = new FakeConsoleIo();

                await runGenerator(RepositoryCreateCommand, { name: "order", module: "Billing", table: "orders", aggregate: true }, io);

                expect(io.commandHints).toEqual([
                    "Map each row to its root and back in toDomain() and toRow(), where the generated file's TODOs say",
                    "Bind the contract to the repository in the module's service provider: container.bind('OrderRepositoryInterface', OrderRepository)",
                    "Inject the contract where its roots are loaded and changed: constructor(private readonly repository: OrderRepositoryInterface)",
                    "Stage what changes with stage() or remove(), then write it with this.commit()",
                ]);
            });

            test("with neither present, the next steps lead with creating the declaration, then the root, before the mapping", async () => {
                await shapeAsVoltisApp(["Billing"]);
                const io = new FakeConsoleIo();

                await runGenerator(RepositoryCreateCommand, { name: "order", module: "Billing", table: "orders", aggregate: true }, io);

                expect(io.commandHints).toEqual([
                    "Create the declaration it imports, which does not exist yet: bun voltis create:table Orders -m Billing",
                    "Create the root it maps rows to, which does not exist yet: modules/Billing/Domain/Entities/Order.ts, " +
                        "where Order extends AggregateRoot from '@shared/Domain/AggregateRoot'",
                    "Map each row to its root and back in toDomain() and toRow(), where the generated file's TODOs say",
                    "Declare the contract its handlers inject, which does not exist yet: modules/Billing/Application/Contracts/OrderRepositoryInterface.ts, " +
                        "where OrderRepositoryInterface extends AggregateRepositoryContract<Order> from 'voltis/application', and OrderRepository implements it",
                    "Bind the contract to the repository in the module's service provider: container.bind('OrderRepositoryInterface', OrderRepository)",
                    "Inject the contract where its roots are loaded and changed: constructor(private readonly repository: OrderRepositoryInterface)",
                    "Stage what changes with stage() or remove(), then write it with this.commit()",
                ]);
            });

            describe("a repository name cased differently from an existing root's or contract's file", () => {
                // 'ORDER' keeps its casing after its first letter, so the root is
                // ORDER, in ORDER.ts, and the contract ORDERRepositoryInterface.
                // Regression: a disk that matches names case-insensitively finds
                // Order.ts for ORDER.ts by path, and the root's import, or the
                // step that creates the missing file, then breaks on a
                // case-sensitive disk or clashes with the file that is there.
                const contractsDirectory = "modules/Billing/Application/Contracts";

                async function shapeBillingWithOrdersTable(): Promise<void>
                {
                    await shapeAsVoltisApp(["Billing"]);
                    expect(await runGenerator(TableCreateCommand, { name: "orders", module: "Billing" })).toBe(0);
                }

                test("an existing root is refused before anything is written, naming the file and the name to pass", async () => {
                    await shapeBillingWithOrdersTable();
                    await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/Order.ts`), "export class Order {}\n");
                    await writeFixtureFile(
                        joinPath(tempBasePath, `${contractsDirectory}/OrderRepositoryInterface.ts`),
                        "export interface OrderRepositoryInterface {}\n"
                    );
                    const io = new FakeConsoleIo();

                    const error = await runGeneratorExpectingError(
                        RepositoryCreateCommand,
                        { name: "ORDER", module: "Billing", table: "orders", aggregate: true },
                        CommandFailedError,
                        io
                    );

                    expect(error.exitCode).toBe(1);
                    expect(error.message).toBe(
                        "A root already exists as 'modules/Billing/Domain/Entities/Order.ts', " +
                        "but ORDERRepository maps the root ORDER, in ORDER.ts, a different file on a case-sensitive disk. " +
                        "Name the repository Order to map the existing root."
                    );
                    expect(io.startedTaskTitles).toEqual([]);
                    expect(io.successLines).toEqual([]);
                    expect(io.commandHints).toEqual([]);
                    expect(existsSync(joinPath(tempBasePath, `${persistenceDirectory}/ORDERRepository.ts`))).toBe(false);

                    // The name it asks for maps the root that is there.
                    expect(await runGenerator(
                        RepositoryCreateCommand,
                        { name: "Order", module: "Billing", table: "orders", aggregate: true },
                        io
                    )).toBe(0);
                    expect(await readGeneratedFile(`${persistenceDirectory}/OrderRepository.ts`)).toContain(
                        "import type { Order } from '@modules/Billing/Domain/Entities/Order';"
                    );
                });

                test("an existing contract is refused before anything is written, naming the file and the name to pass", async () => {
                    await shapeBillingWithOrdersTable();
                    await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/ORDER.ts`), "export class ORDER {}\n");
                    await writeFixtureFile(
                        joinPath(tempBasePath, `${contractsDirectory}/OrderRepositoryInterface.ts`),
                        "export interface OrderRepositoryInterface {}\n"
                    );
                    const io = new FakeConsoleIo();

                    const error = await runGeneratorExpectingError(
                        RepositoryCreateCommand,
                        { name: "ORDER", module: "Billing", table: "orders", aggregate: true },
                        CommandFailedError,
                        io
                    );

                    expect(error.exitCode).toBe(1);
                    expect(error.message).toBe(
                        "A contract already exists as 'modules/Billing/Application/Contracts/OrderRepositoryInterface.ts', " +
                        "but ORDERRepository has the contract ORDERRepositoryInterface, in ORDERRepositoryInterface.ts, " +
                        "a different file on a case-sensitive disk. Name the repository Order to use the existing contract."
                    );
                    expect(io.startedTaskTitles).toEqual([]);
                    expect(io.successLines).toEqual([]);
                    expect(io.commandHints).toEqual([]);
                    expect(existsSync(joinPath(tempBasePath, `${persistenceDirectory}/ORDERRepository.ts`))).toBe(false);
                });

                test.each(["order", "oRDER"])(
                    "a root whose name no repository name gives (%s.ts) is refused without a name to pass, since none would map it",
                    async (existingRootName) => {
                        await shapeBillingWithOrdersTable();
                        await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/${existingRootName}.ts`), "export class Root {}\n");

                        const error = await runGeneratorExpectingError(
                            RepositoryCreateCommand,
                            { name: "ORDER", module: "Billing", table: "orders", aggregate: true },
                            CommandFailedError
                        );

                        expect(error.message).toBe(
                            `A root already exists as 'modules/Billing/Domain/Entities/${existingRootName}.ts', ` +
                            "but ORDERRepository maps the root ORDER, in ORDER.ts, a different file on a case-sensitive disk."
                        );
                    }
                );

                test("a root whose name holds a letter only case-folding makes an ASCII one (a Kelvin sign for k) is refused without a name to pass", async () => {
                    // U+212A lower-cases to "k", so Bac\u212Aup.ts differs from Backup.ts in case
                    // alone, though no repository name derives a file name from it.
                    await shapeAsVoltisApp(["Billing"]);
                    await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/Bac\u212Aup.ts`), "export class Root {}\n");

                    const error = await runGeneratorExpectingError(
                        RepositoryCreateCommand,
                        { name: "backup", module: "Billing", aggregate: true },
                        CommandFailedError
                    );

                    expect(error.message).toBe(
                        "A root already exists as 'modules/Billing/Domain/Entities/Bac\u212Aup.ts', " +
                        "but BackupRepository maps the root Backup, in Backup.ts, a different file on a case-sensitive disk."
                    );
                });

                test("a contract whose name no repository name gives (a lower-case suffix) is refused without a name to pass", async () => {
                    await shapeBillingWithOrdersTable();
                    await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/ORDER.ts`), "export class ORDER {}\n");
                    await writeFixtureFile(
                        joinPath(tempBasePath, `${contractsDirectory}/ORDERRepositoryinterface.ts`),
                        "export interface ORDERRepositoryinterface {}\n"
                    );

                    const error = await runGeneratorExpectingError(
                        RepositoryCreateCommand,
                        { name: "ORDER", module: "Billing", table: "orders", aggregate: true },
                        CommandFailedError
                    );

                    expect(error.message).toBe(
                        "A contract already exists as 'modules/Billing/Application/Contracts/ORDERRepositoryinterface.ts', " +
                        "but ORDERRepository has the contract ORDERRepositoryInterface, in ORDERRepositoryInterface.ts, " +
                        "a different file on a case-sensitive disk."
                    );
                });

                test("a module directory holding control characters is sanitised in the root's refusal, as it is wherever the output names the module", async () => {
                    const hostileModuleName = "Bil\x1B[31mling";
                    await shapeAsVoltisApp([hostileModuleName]);
                    await writeFixtureFile(
                        joinPath(tempBasePath, "modules", hostileModuleName, "Domain/Entities/Order.ts"),
                        "export class Order {}\n"
                    );

                    const error = await runGeneratorExpectingError(
                        RepositoryCreateCommand,
                        { name: "ORDER", module: hostileModuleName, aggregate: true },
                        CommandFailedError
                    );

                    expect(error.message).toContain("A root already exists as 'modules/Bil[31mling/Domain/Entities/Order.ts', ");
                    expect(error.message).not.toContain("\x1B");
                });

                test("a module directory holding control characters is sanitised in the contract's refusal too", async () => {
                    const hostileModuleName = "Bil\x1B[31mling";
                    await shapeAsVoltisApp([hostileModuleName]);
                    await writeFixtureFile(
                        joinPath(tempBasePath, "modules", hostileModuleName, "Domain/Entities/ORDER.ts"),
                        "export class ORDER {}\n"
                    );
                    await writeFixtureFile(
                        joinPath(tempBasePath, "modules", hostileModuleName, "Application/Contracts/OrderRepositoryInterface.ts"),
                        "export interface OrderRepositoryInterface {}\n"
                    );

                    const error = await runGeneratorExpectingError(
                        RepositoryCreateCommand,
                        { name: "ORDER", module: hostileModuleName, aggregate: true },
                        CommandFailedError
                    );

                    expect(error.message).toContain(
                        "A contract already exists as 'modules/Bil[31mling/Application/Contracts/OrderRepositoryInterface.ts', "
                    );
                    expect(error.message).not.toContain("\x1B");
                });

                test("the checks are --aggregate's: a table repository named ORDER ignores a root and a contract cased otherwise", async () => {
                    await shapeBillingWithOrdersTable();
                    await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/Order.ts`), "export class Order {}\n");
                    await writeFixtureFile(
                        joinPath(tempBasePath, `${contractsDirectory}/OrderRepositoryInterface.ts`),
                        "export interface OrderRepositoryInterface {}\n"
                    );

                    expect(await runGenerator(RepositoryCreateCommand, { name: "ORDER", module: "Billing", table: "orders" })).toBe(0);
                });

                caseSensitiveDiskTest("a root and a contract under exactly the names given are found when other files differ from them only in case: neither refused nor given a step", async () => {
                    await shapeBillingWithOrdersTable();

                    for (const rootAndContractName of ["Order", "ORDER"])
                    {
                        await writeFixtureFile(joinPath(tempBasePath, `${rootsDirectory}/${rootAndContractName}.ts`), "export class Root {}\n");
                        await writeFixtureFile(
                            joinPath(tempBasePath, `${contractsDirectory}/${rootAndContractName}RepositoryInterface.ts`),
                            "export interface Contract {}\n"
                        );
                    }

                    const io = new FakeConsoleIo();

                    expect(await runGenerator(
                        RepositoryCreateCommand,
                        { name: "ORDER", module: "Billing", table: "orders", aggregate: true },
                        io
                    )).toBe(0);

                    expect(io.commandHints.some((commandHint) => commandHint.includes("does not exist yet"))).toBe(false);
                });
            });

            test("without --table, the next steps lead with importing the table, then creating the missing root", async () => {
                await shapeAsVoltisApp(["Billing"]);
                const io = new FakeConsoleIo();

                await runGenerator(RepositoryCreateCommand, { name: "order", module: "Billing", aggregate: true }, io);

                expect(io.commandHints.slice(0, 3)).toEqual([
                    "Import the table it persists, where the generated file's TODO says",
                    "Create the root it maps rows to, which does not exist yet: modules/Billing/Domain/Entities/Order.ts, " +
                        "where Order extends AggregateRoot from '@shared/Domain/AggregateRoot'",
                    "Map each row to its root and back in toDomain() and toRow(), where the generated file's TODOs say",
                ]);
            });

            test("--aggregate with --shared is refused before anything is written — the shared tree holds no roots for the stub to import", async () => {
                await shapeAsVoltisApp([]);
                const io = new FakeConsoleIo();

                const error = await runGeneratorExpectingError(
                    RepositoryCreateCommand,
                    { name: "audit-entry", shared: true, table: "audit-log", aggregate: true },
                    CommandFailedError,
                    io
                );

                expect(error.exitCode).toBe(1);
                expect(error.message).toBe(
                    "--aggregate cannot be combined with --shared: an aggregate root lives in a module's Domain/Entities/, " +
                    "and the shared tree holds none. Generate the repository in the module that owns its root, with --module=<Name>."
                );
                expect(io.startedTaskTitles).toEqual([]);
                expect(directoryExists("shared/Infrastructure")).toBe(false);
            });

            test.each([
                ["infer-row", "InferRow"],
                ["InferInsert", "InferInsert"],
                ["AggregateRepositoryRepository", "AggregateRepository"],
            ])(
                "a name whose root would collide with the stub's own imports (%j maps %s) is refused before the module prompt",
                async (rawName, refusedRootName) => {
                    await shapeAsVoltisApp(["Billing", "Crm"]);
                    const io = new FakeConsoleIo();
                    io.interactive = true;
                    io.suggestAnswer = "Billing";

                    const error = await runGeneratorExpectingError(
                        RepositoryCreateCommand,
                        { name: rawName, aggregate: true },
                        InvalidGeneratorNameError,
                        io
                    );

                    expect(error.message).toBe(
                        `Cannot derive a class name from '${rawName}'. ` +
                        `With --aggregate it would map the root ${refusedRootName}, a name the generated file already imports. ` +
                        "Name the repository after the root it maps (e.g. 'Order' becomes OrderRepository over Order)."
                    );
                    expect(io.suggestCalls).toEqual([]);
                    expect(io.startedTaskTitles).toEqual([]);
                }
            );

            test("the root refusal is --aggregate's alone — a table repository imports none of those names, so infer-row is accepted without it", async () => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(RepositoryCreateCommand, { name: "infer-row", module: "Billing", table: "tags" })).toBe(0);
                expect(await readGeneratedFile(`${persistenceDirectory}/InferRowRepository.ts`)).toContain(
                    "export class InferRowRepository extends TableRepository<typeof tags>"
                );
            });

            test("a module directory containing a single quote is escaped in the root's import specifier too", async () => {
                await shapeAsVoltisApp(["O'Brien"]);

                expect(await runGenerator(RepositoryCreateCommand, { name: "tag", module: "O'Brien", table: "tags", aggregate: true })).toBe(0);

                const generated = await readGeneratedFile("modules/O'Brien/Infrastructure/Persistence/TagRepository.ts");

                expect(generated).toContain("import type { Tag } from '@modules/O\\'Brien/Domain/Entities/Tag';");
                expectParsesAsTypeScript(generated);
            });
        });

        test("an existing <Name>Repository.ts without --force throws GeneratorTargetExistsError naming the path and leaves the file untouched", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const existingContents = "// hand-written repository — must survive\n";
            const targetRelativePath = `${persistenceDirectory}/TagRepository.ts`;
            await writeFixtureFile(joinPath(tempBasePath, targetRelativePath), existingContents);

            const error = await runGeneratorExpectingError(
                RepositoryCreateCommand,
                { name: "tag", module: "Billing", table: "tags" },
                GeneratorTargetExistsError
            );

            expect(error.targetPath).toBe(targetRelativePath);
            expect(await readGeneratedFile(targetRelativePath)).toBe(existingContents);
        });

        test("--force rewrites an existing <Name>Repository.ts with the freshly rendered stub", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const targetRelativePath = `${persistenceDirectory}/TagRepository.ts`;
            await writeFixtureFile(joinPath(tempBasePath, targetRelativePath), "// stale contents\n");

            expect(await runGenerator(RepositoryCreateCommand, { name: "tag", module: "Billing", table: "tags", force: true })).toBe(0);

            const generated = await readGeneratedFile(targetRelativePath);

            expect(generated).not.toContain("stale contents");
            expect(generated).toContain("export class TagRepository extends TableRepository<typeof tags>");
        });
    });

    describe("create:resource", () => {
        const resourcesDirectory = "modules/Billing/Interface/Resources";

        describe("command metadata and signature", () => {
            test("carries an explicit displayName and the one-line description the command list renders", () => {
                expect(ResourceCreateCommand.displayName).toBe("ResourceCreateCommand");
                expect(ResourceCreateCommand.description).toBe("Generate an API resource under Interface/Resources/.");
            });

            test("the signature is create:resource with one required name argument", () => {
                expect(ResourceCreateCommand.signature.commandName).toBe("create:resource");
                expect(ResourceCreateCommand.signature.argumentDefinitions).toEqual([
                    {
                        name: "name",
                        kind: ArgumentKind.Single,
                        required: true,
                        defaultValue: null,
                        description: "The resource name in any separator style (CalendarEvent, CalendarEventResource, calendar-event)",
                    },
                ]);
            });

            test("the signature declares the valued --module and --table options with the -m and -t shortcuts and the force flag — in that order, nothing else; a resource is a module's, like a controller", () => {
                expect(ResourceCreateCommand.signature.optionDefinitions).toEqual([
                    {
                        name: "module",
                        shortcut: "m",
                        takesValue: true,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Target module (prompted when omitted)",
                    },
                    {
                        name: "table",
                        shortcut: "t",
                        takesValue: true,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "The table whose rows it shapes, as create:table was given it (tags, CalendarEvents)",
                    },
                    {
                        name: "force",
                        shortcut: null,
                        takesValue: false,
                        array: false,
                        required: false,
                        defaultValue: null,
                        description: "Overwrite the file if it already exists",
                    },
                ]);
            });
        });

        test("with --table, writes <Name>Resource.ts into the module's Interface/Resources/, typing its input as the table's row", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(
                ResourceCreateCommand,
                { name: "calendar-event", module: "Billing", table: "calendar-events" },
                io
            );

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile(`${resourcesDirectory}/CalendarEventResource.ts`);

            expect(generated).toContain("import { Resource } from 'voltis/http';");
            expect(generated).toContain("import type { InferRow } from 'voltis/database';");
            expect(generated).toContain(
                "import type { calendarEvents } from '@modules/Billing/Infrastructure/Persistence/Schema/CalendarEventsTable';"
            );
            expect(generated).toContain("/** A calendar_events row, as the query builder and the table's repository hand it back. */");
            expect(generated).toContain("type CalendarEventRow = InferRow<typeof calendarEvents>;");
            expect(generated).toContain(" * The calendar_events table's rows as a response carries them: toJson()");
            expect(generated).toContain("export class CalendarEventResource extends Resource<CalendarEventRow>");
            expect(generated).toContain("    public static readonly displayName: string = 'CalendarEventResource';");
            expect(generated).toContain("    public toJson(row: CalendarEventRow)");
            expect(generated).toContain("            // TODO: name each field a response carries, e.g. id: row.id.");
            expect(generated).not.toContain("{{");
            expectParsesAsTypeScript(generated);

            expect(io.startedTaskTitles).toEqual(["Creating directories", `Writing ${resourcesDirectory}/CalendarEventResource.ts`]);
            expect(io.successLines).toEqual([`Resource created: ${resourcesDirectory}/CalendarEventResource.ts`]);
        });

        test("without --table, its input is a placeholder alias over object named after the resource, under a TODO to replace it — and it compiles as written", async () => {
            await shapeAsVoltisApp(["Billing"]);

            expect(await runGenerator(ResourceCreateCommand, { name: "calendar-event", module: "Billing" })).toBe(0);

            const generated = await readGeneratedFile(`${resourcesDirectory}/CalendarEventResource.ts`);

            expect(generated).toContain("// TODO: replace this alias with the type the resource shapes — a DTO, a");
            expect(generated).toContain("type CalendarEvent = object;");
            expect(generated).toContain(" * CalendarEvent values as a response carries them: toJson() builds a");
            expect(generated).toContain("export class CalendarEventResource extends Resource<CalendarEvent>");
            expect(generated).toContain("    public toJson(input: CalendarEvent)");
            expect(generated.match(/^import /gm)).toHaveLength(1);
            expect(generated).not.toContain("{{");
            expectParsesAsTypeScript(generated);
        });

        test("--table imports the very file and const create:table writes for that name, an acronym-led one included", async () => {
            await shapeAsVoltisApp(["Billing"]);

            expect(await runGenerator(TableCreateCommand, { name: "HTTPLog", module: "Billing" })).toBe(0);
            expect(await runGenerator(ResourceCreateCommand, { name: "log-entry", module: "Billing", table: "HTTPLog" })).toBe(0);

            expect(await readGeneratedFile("modules/Billing/Infrastructure/Persistence/Schema/HTTPLogTable.ts")).toContain(
                "export const httpLog = table("
            );
            expect(await readGeneratedFile(`${resourcesDirectory}/LogEntryResource.ts`)).toContain(
                "import type { httpLog } from '@modules/Billing/Infrastructure/Persistence/Schema/HTTPLogTable';"
            );
        });

        test("the next steps over a declaration that exists: naming the fields, then returning it from a controller", async () => {
            await shapeAsVoltisApp(["Billing"]);
            expect(await runGenerator(TableCreateCommand, { name: "calendar-events", module: "Billing" })).toBe(0);
            const io = new FakeConsoleIo();

            await runGenerator(ResourceCreateCommand, { name: "calendar-event", module: "Billing", table: "calendar-events" }, io);

            expect(io.commandHintLeads).toEqual(["Next steps:"]);
            expect(io.commandHints).toEqual([
                "Name the fields a response carries in toJson(), where the generated file's TODO says",
                "Return it from a controller: context.response.json(CalendarEventResource.make(value)), " +
                    "or CalendarEventResource.collection(values) for a list",
            ]);
        });

        test("--table over a declaration that does not exist yet leads the next steps with the create:table command that writes it", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            await runGenerator(ResourceCreateCommand, { name: "calendar-event", module: "Billing", table: "calendar-events" }, io);

            expect(io.commandHints[0]).toBe(
                "Create the declaration it shapes, which does not exist yet: bun voltis create:table CalendarEvents -m Billing"
            );
            expect(io.commandHints).toHaveLength(3);
        });

        test("without --table, the next steps lead with replacing the placeholder alias", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            await runGenerator(ResourceCreateCommand, { name: "calendar-event", module: "Billing" }, io);

            expect(io.commandHints).toEqual([
                "Replace the CalendarEvent TODO alias with the type it shapes",
                "Name the fields a response carries in toJson(), where the generated file's TODO says",
                "Return it from a controller: context.response.json(CalendarEventResource.make(value)), " +
                    "or CalendarEventResource.collection(values) for a list",
            ]);
        });

        test.each(["CalendarEventResource", "calendar_event_resource"])(
            "a name already carrying the Resource suffix (%j) is not doubled — the file is CalendarEventResource.ts",
            async (rawName) => {
                await shapeAsVoltisApp(["Billing"]);

                expect(await runGenerator(ResourceCreateCommand, { name: rawName, module: "Billing" })).toBe(0);

                const generated = await readGeneratedFile(`${resourcesDirectory}/CalendarEventResource.ts`);

                expect(generated).toContain("export class CalendarEventResource extends Resource<CalendarEvent>");
                expect(generated).not.toContain("ResourceResource");
            }
        );

        test.each([
            ["infer", { table: "tags" }, "InferRow"],
            ["resource-resource", {}, "Resource"],
        ] as ReadonlyArray<readonly [string, ParsedArgumentValues, string]>)(
            "a name whose input alias would collide with the stub's own imports (%j, its input %s) is refused before the module prompt",
            async (rawName, extraValues, refusedInputType) => {
                await shapeAsVoltisApp(["Billing", "Crm"]);
                const io = new FakeConsoleIo();
                io.interactive = true;
                io.suggestAnswer = "Billing";

                const error = await runGeneratorExpectingError(
                    ResourceCreateCommand,
                    { name: rawName, ...extraValues },
                    InvalidGeneratorNameError,
                    io
                );

                expect(error.message).toBe(
                    `Cannot derive a class name from '${rawName}'. ` +
                    `The resource's input would be named ${refusedInputType}, a name the generated file already imports. ` +
                    "Name the resource after what it shapes (e.g. 'CalendarEvent' becomes CalendarEventResource)."
                );
                expect(io.suggestCalls).toEqual([]);
                expect(io.startedTaskTitles).toEqual([]);
            }
        );

        test("the input-alias refusal follows the alias the stub writes — 'infer' without --table names its input Infer, which collides with nothing", async () => {
            await shapeAsVoltisApp(["Billing"]);

            expect(await runGenerator(ResourceCreateCommand, { name: "infer", module: "Billing" })).toBe(0);
            expect(await readGeneratedFile(`${resourcesDirectory}/InferResource.ts`)).toContain("type Infer = object;");
        });

        test.each(["resource", "Resource"])(
            "the bare artefact word (%j) is refused by the base suffix guard — nothing remains once the suffix is applied",
            async (rawName) => {
                await shapeAsVoltisApp(["Billing"]);

                const error = await runGeneratorExpectingError(
                    ResourceCreateCommand,
                    { name: rawName, module: "Billing" },
                    InvalidGeneratorNameError
                );

                expect(error.message).toContain(
                    `'${rawName}' names only the artefact type — nothing remains once the 'Resource' suffix is applied.`
                );
            }
        );

        test("a module directory containing a single quote is escaped in the table's import specifier, so the emitted import still parses", async () => {
            await shapeAsVoltisApp(["O'Brien"]);

            expect(await runGenerator(ResourceCreateCommand, { name: "tag", module: "O'Brien", table: "tags" })).toBe(0);

            const generated = await readGeneratedFile("modules/O'Brien/Interface/Resources/TagResource.ts");

            expect(generated).toContain("import type { tags } from '@modules/O\\'Brien/Infrastructure/Persistence/Schema/TagsTable';");
            expectParsesAsTypeScript(generated);
        });
    });

    describe("--table, as create:repository and create:resource share it", () => {
        // The option's own rules — the names, every refusal message, the
        // shell quoting — are NamedTableDeclaration's, pinned in its unit
        // test; these cases pin each generator's wiring to them.
        const tableOptionGuidance =
            "--table takes the name of one table as create:table was given it: letters, digits, dashes or underscores, " +
            "starting with a letter, and more than the word 'table' itself (e.g. --table=tags or --table=calendar-events).";

        /** Each generator taking --table, and where its `entry` file lands in Billing. */
        const tableGenerators: ReadonlyArray<readonly [string, GeneratorClass, string]> = [
            ["create:repository", RepositoryCreateCommand, "modules/Billing/Infrastructure/Persistence/EntryRepository.ts"],
            ["create:resource", ResourceCreateCommand, "modules/Billing/Interface/Resources/EntryResource.ts"],
        ];

        const printedCommandCases = tableGenerators.flatMap(([label, generatorClass, targetPath]) =>
            ["calendar events", "HTTPLog"].map((rawTableName) => [label, generatorClass, targetPath, rawTableName] as const)
        );

        test.each(tableGenerators)(
            "%s refuses a --table whose declaration create:table would refuse, before the module prompt",
            async (_label, generatorClass) => {
                // Several modules and no --module: the generator would ask
                // which module, so an empty prompt record proves the
                // refusal comes first.
                await shapeAsVoltisApp(["Billing", "Crm"]);
                const io = new FakeConsoleIo();
                io.interactive = true;
                io.suggestAnswer = "Billing";

                const error = await runGeneratorExpectingError(generatorClass, { name: "entry", table: "class" }, InvalidGeneratorNameError, io);

                expect(error.message).toContain("--table 'class' names a table create:table would refuse");
                expect(io.suggestCalls).toEqual([]);
                expect(io.startedTaskTitles).toEqual([]);
            }
        );

        test.each(tableGenerators)(
            "%s refuses a --table value that names no table, before the module prompt",
            async (_label, generatorClass) => {
                await shapeAsVoltisApp(["Billing", "Crm"]);
                const io = new FakeConsoleIo();
                io.interactive = true;
                io.suggestAnswer = "Billing";

                const error = await runGeneratorExpectingError(generatorClass, { name: "entry", table: "2fast" }, InvalidGeneratorNameError, io);

                expect(error.message).toBe(`Cannot derive a class name from '2fast'. ${tableOptionGuidance}`);
                expect(io.suggestCalls).toEqual([]);
            }
        );

        test.each(tableGenerators)(
            "%s imports a table only the shared tree declares, with no create:table step — never a second declaration in the module",
            async (_label, generatorClass, targetPath) => {
                await shapeAsVoltisApp(["Billing"]);
                expect(await runGenerator(TableCreateCommand, { name: "audit-log", shared: true })).toBe(0);
                const io = new FakeConsoleIo();

                expect(await runGenerator(generatorClass, { name: "entry", module: "Billing", table: "audit-log" }, io)).toBe(0);

                expect(await readGeneratedFile(targetPath)).toMatch(
                    /import (type )?\{ auditLog \} from '@shared\/Infrastructure\/Persistence\/Schema\/AuditLogTable';/
                );
                expect(io.commandHints.some((commandHint) => commandHint.includes("create:table"))).toBe(false);
            }
        );

        test.each(tableGenerators)(
            "%s imports the module's own declaration when the shared tree declares the table too",
            async (_label, generatorClass, targetPath) => {
                await shapeAsVoltisApp(["Billing"]);
                expect(await runGenerator(TableCreateCommand, { name: "tags", module: "Billing" })).toBe(0);
                expect(await runGenerator(TableCreateCommand, { name: "tags", shared: true })).toBe(0);

                expect(await runGenerator(generatorClass, { name: "entry", module: "Billing", table: "tags" })).toBe(0);

                expect(await readGeneratedFile(targetPath)).toMatch(
                    /import (type )?\{ tags \} from '@modules\/Billing\/Infrastructure\/Persistence\/Schema\/TagsTable';/
                );
            }
        );

        describe("a --table value cased differently from an existing declaration's file", () => {
            // create:table's naming keeps a value's casing after each word's
            // first letter, so --table=POSTS names POSTSTable.ts, never
            // PostsTable.ts. Regression: a disk that matches names
            // case-insensitively, as macOS's does by default, finds PostsTable.ts
            // for it by path, and the import written for POSTSTable.ts then
            // fails on a case-sensitive disk, while the printed create:table
            // step either clashes with PostsTable.ts or declares the same table
            // a second time. The generators refuse the run instead.
            const moduleDeclarationRefusal =
                "A declaration already exists as 'modules/Billing/Infrastructure/Persistence/Schema/PostsTable.ts', " +
                "but --table=POSTS names POSTSTable.ts, a different file on a case-sensitive disk. " +
                "Pass --table=Posts to import the existing declaration.";

            test.each(tableGenerators)(
                "%s refuses a --table cased differently from the module's declaration before anything is written, naming the file and the casing to pass",
                async (_label, generatorClass, targetPath) => {
                    await shapeAsVoltisApp(["Billing"]);
                    expect(await runGenerator(TableCreateCommand, { name: "posts", module: "Billing" })).toBe(0);
                    const io = new FakeConsoleIo();

                    const error = await runGeneratorExpectingError(
                        generatorClass,
                        { name: "entry", module: "Billing", table: "POSTS" },
                        CommandFailedError,
                        io
                    );

                    expect(error.exitCode).toBe(1);
                    expect(error.message).toBe(moduleDeclarationRefusal);
                    expect(io.startedTaskTitles).toEqual([]);
                    expect(io.successLines).toEqual([]);
                    expect(io.commandHints).toEqual([]);
                    expect(existsSync(joinPath(tempBasePath, targetPath))).toBe(false);
                }
            );

            test.each(tableGenerators)(
                "%s accepts the casing the refusal names: --table=Posts imports PostsTable.ts, with no create:table step",
                async (_label, generatorClass, targetPath) => {
                    await shapeAsVoltisApp(["Billing"]);
                    expect(await runGenerator(TableCreateCommand, { name: "posts", module: "Billing" })).toBe(0);
                    const io = new FakeConsoleIo();

                    expect(await runGenerator(generatorClass, { name: "entry", module: "Billing", table: "Posts" }, io)).toBe(0);

                    expect(await readGeneratedFile(targetPath)).toMatch(
                        /import (type )?\{ posts \} from '@modules\/Billing\/Infrastructure\/Persistence\/Schema\/PostsTable';/
                    );
                    expect(io.commandHints.some((commandHint) => commandHint.includes("create:table"))).toBe(false);
                }
            );

            test.each(tableGenerators)(
                "%s is not talked past the refusal by --force, which overwrites the generated file and has no say over a declaration it imports",
                async (_label, generatorClass, targetPath) => {
                    await shapeAsVoltisApp(["Billing"]);
                    expect(await runGenerator(TableCreateCommand, { name: "posts", module: "Billing" })).toBe(0);
                    const io = new FakeConsoleIo();

                    const error = await runGeneratorExpectingError(
                        generatorClass,
                        { name: "entry", module: "Billing", table: "POSTS", force: true },
                        CommandFailedError,
                        io
                    );

                    expect(error.message).toBe(moduleDeclarationRefusal);
                    expect(io.startedTaskTitles).toEqual([]);
                    expect(existsSync(joinPath(tempBasePath, targetPath))).toBe(false);
                }
            );

            test.each(tableGenerators)(
                "%s refuses a --table cased differently from a declaration only the shared tree holds, naming the shared file — never a second declaration in the module",
                async (_label, generatorClass, targetPath) => {
                    await shapeAsVoltisApp(["Billing"]);
                    expect(await runGenerator(TableCreateCommand, { name: "posts", shared: true })).toBe(0);
                    const io = new FakeConsoleIo();

                    const error = await runGeneratorExpectingError(
                        generatorClass,
                        { name: "entry", module: "Billing", table: "POSTS" },
                        CommandFailedError,
                        io
                    );

                    expect(error.message).toBe(
                        "A declaration already exists as 'shared/Infrastructure/Persistence/Schema/PostsTable.ts', " +
                        "but --table=POSTS names POSTSTable.ts, a different file on a case-sensitive disk. " +
                        "Pass --table=Posts to import the existing declaration."
                    );
                    expect(io.startedTaskTitles).toEqual([]);
                    expect(existsSync(joinPath(tempBasePath, targetPath))).toBe(false);
                    expect(directoryExists("modules/Billing/Infrastructure/Persistence/Schema")).toBe(false);
                }
            );

            test.each(tableGenerators)(
                "%s looks in the module the prompt picked, after the pick: the picked module's file cased otherwise refuses the run",
                async (_label, generatorClass, targetPath) => {
                    await shapeAsVoltisApp(["Billing", "Crm"]);
                    expect(await runGenerator(TableCreateCommand, { name: "posts", module: "Crm" })).toBe(0);
                    const io = new FakeConsoleIo();
                    io.interactive = true;
                    io.suggestAnswer = "Crm";

                    const error = await runGeneratorExpectingError(
                        generatorClass,
                        { name: "entry", table: "POSTS" },
                        CommandFailedError,
                        io
                    );

                    expect(error.message).toBe(
                        "A declaration already exists as 'modules/Crm/Infrastructure/Persistence/Schema/PostsTable.ts', " +
                        "but --table=POSTS names POSTSTable.ts, a different file on a case-sensitive disk. " +
                        "Pass --table=Posts to import the existing declaration."
                    );
                    expect(io.suggestCalls).toHaveLength(1);
                    expect(io.startedTaskTitles).toEqual([]);
                    expect(existsSync(joinPath(tempBasePath, targetPath.replace("Billing", "Crm")))).toBe(false);
                }
            );

            test.each(tableGenerators)(
                "%s does not count another module's file cased otherwise: the prompt's pick of the module that holds none writes the file, and the next steps create the declaration it imports",
                async (_label, generatorClass, targetPath) => {
                    await shapeAsVoltisApp(["Billing", "Crm"]);
                    expect(await runGenerator(TableCreateCommand, { name: "posts", module: "Crm" })).toBe(0);
                    const io = new FakeConsoleIo();
                    io.interactive = true;
                    io.suggestAnswer = "Billing";

                    expect(await runGenerator(generatorClass, { name: "entry", table: "POSTS" }, io)).toBe(0);

                    expect(await readGeneratedFile(targetPath)).toMatch(
                        /import (type )?\{ posts \} from '@modules\/Billing\/Infrastructure\/Persistence\/Schema\/POSTSTable';/
                    );
                    expect(io.commandHints[0]).toEndWith(", which does not exist yet: bun voltis create:table POSTS -m Billing");
                }
            );

            for (const [label, generatorClass, targetPath] of tableGenerators)
            {
                caseSensitiveDiskTest(
                    `${label} finds the declaration under exactly the --table name when another file differs from it only in case: neither refused nor given a create:table step`,
                    async () => {
                        await shapeAsVoltisApp(["Billing"]);
                        expect(await runGenerator(TableCreateCommand, { name: "posts", module: "Billing" })).toBe(0);
                        expect(await runGenerator(TableCreateCommand, { name: "POSTS", module: "Billing" })).toBe(0);
                        const io = new FakeConsoleIo();

                        expect(await runGenerator(generatorClass, { name: "entry", module: "Billing", table: "POSTS" }, io)).toBe(0);

                        expect(await readGeneratedFile(targetPath)).toMatch(
                            /import (type )?\{ posts \} from '@modules\/Billing\/Infrastructure\/Persistence\/Schema\/POSTSTable';/
                        );
                        expect(io.commandHints.some((commandHint) => commandHint.includes("create:table"))).toBe(false);
                    }
                );
            }
        });

        test.each(tableGenerators)(
            "for %s, another module's declaration is not the one the stub imports — the step names the target module's",
            async (_label, generatorClass) => {
                await shapeAsVoltisApp(["Billing", "Crm"]);
                expect(await runGenerator(TableCreateCommand, { name: "tags", module: "Crm" })).toBe(0);
                const io = new FakeConsoleIo();

                await runGenerator(generatorClass, { name: "entry", module: "Billing", table: "tags" }, io);

                expect(io.commandHints[0]).toEndWith(": bun voltis create:table Tags -m Billing");
            }
        );

        test.each(printedCommandCases)(
            "%s: running the printed create:table command for --table %j writes the very file the stub imports",
            async (_label, generatorClass, targetPath, rawTableName) => {
                // The command names the table as its declaration's file does,
                // so it reproduces that file whatever spelling --table took —
                // a space included, which a pasted command would split.
                await shapeAsVoltisApp(["Billing"]);
                const io = new FakeConsoleIo();

                await runGenerator(generatorClass, { name: "entry", module: "Billing", table: rawTableName }, io);

                const printedCommand = /: bun voltis create:table (\S+) -m Billing$/.exec(io.commandHints[0] ?? "");

                expect(printedCommand).not.toBeNull();
                expect(await runGenerator(TableCreateCommand, { name: printedCommand?.[1], module: "Billing" })).toBe(0);

                const importedFile = /from '@modules\/Billing\/Infrastructure\/Persistence\/Schema\/(\w+)';/.exec(
                    await readGeneratedFile(targetPath)
                )?.[1];

                expect(importedFile).toBeDefined();
                // Read from the listing, never looked up by path: a disk that
                // matches names case-insensitively would find a file whose
                // name differs from the import in case.
                expect(readdirSync(joinPath(tempBasePath, "modules/Billing/Infrastructure/Persistence/Schema"))).toContain(
                    `${importedFile}.ts`
                );
            }
        );
    });

    describe("target collisions", () => {
        test("an existing target without --force throws GeneratorTargetExistsError from the atomic exclusive-create write", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const existingContents = "// original contents — must survive\n";
            const targetRelativePath = "modules/Billing/Interface/Commands/SendEmailsCommand.ts";
            await writeFixtureFile(joinPath(tempBasePath, targetRelativePath), existingContents);

            const io = new FakeConsoleIo();
            const error = await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "send-emails", module: "Billing" },
                GeneratorTargetExistsError,
                io
            );

            expect(error.code).toBe("generator-target-exists");
            expect(error.targetPath).toBe(targetRelativePath);
            expect(error.message).toContain("already exists. Pass --force to overwrite it.");

            // The refusal comes from the write step itself — the 'wx'
            // flag folds the exists-check and the write into one atomic
            // operation, so there is no separate resolve step to race.
            expect(io.startedTaskTitles).toEqual(["Creating directories", `Writing ${targetRelativePath}`]);
            // The existing file is byte-for-byte untouched.
            expect(await readGeneratedFile(targetRelativePath)).toBe(existingContents);
        });

        test("--force overwrites the existing file with the freshly rendered stub", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const targetRelativePath = "modules/Billing/Interface/Commands/SendEmailsCommand.ts";
            await writeFixtureFile(joinPath(tempBasePath, targetRelativePath), "// stale contents\n");

            const exitCode = await runGenerator(CommandCreateCommand, { name: "send-emails", module: "Billing", force: true });

            expect(exitCode).toBe(0);

            const generated = await readGeneratedFile(targetRelativePath);

            expect(generated).not.toContain("stale contents");
            expect(generated).toContain("export class SendEmailsCommand extends ConsoleCommand");
        });
    });

    describe("module resolution", () => {
        test("with exactly one module and no --module, the generator auto-targets it and says so", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            await runGenerator(CommandCreateCommand, { name: "send-emails" }, io);

            expect(io.commentLines).toContain("Targeting the only module: Billing");
            expect(await Bun.file(joinPath(tempBasePath, "modules/Billing/Interface/Commands/SendEmailsCommand.ts")).exists()).toBe(true);
        });

        test("with several modules, no --module, and a non-interactive session, the generator demands --module via NonInteractivePromptError", async () => {
            await shapeAsVoltisApp(["Billing", "Crm"]);
            const io = new FakeConsoleIo();
            io.interactive = false;

            const error = await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "send-emails" },
                NonInteractivePromptError,
                io
            );

            expect(error.code).toBe("non-interactive-prompt");
            expect(error.message).toContain("Cannot prompt for '--module' while running non-interactively.");
            expect(io.startedTaskTitles).toEqual([]);
        });

        test("with several modules and an interactive session, the module comes from the suggest prompt over the discovered names", async () => {
            await shapeAsVoltisApp(["Billing", "Crm"]);
            const io = new FakeConsoleIo();
            io.interactive = true;
            io.suggestAnswer = "Crm";

            await runGenerator(CommandCreateCommand, { name: "send-emails" }, io);

            expect(io.suggestCalls).toHaveLength(1);
            expect(io.suggestCalls[0]?.question).toBe("Which module should this land in?");
            expect(io.suggestCalls[0]?.suggestions).toEqual(["Billing", "Crm"]);
            expect(await Bun.file(joinPath(tempBasePath, "modules/Crm/Interface/Commands/SendEmailsCommand.ts")).exists()).toBe(true);
        });

        test("the suggest prompt offers the module names sanitised for display, and the pick is mapped back to the directory's raw name on disk", async () => {
            // The choices are rendered, so a control byte in a directory
            // name must be stripped before it reaches the terminal; the
            // answer the user picks is the STRIPPED spelling, which names
            // no directory — the generator must hand back the raw name,
            // never write under the sanitised one.
            const controlByteModuleName = "Bil\x1b[31ming";

            expect(controlByteModuleName.charCodeAt(3)).toBe(0x1b);

            await shapeAsVoltisApp(["Alpha", controlByteModuleName]);
            const io = new FakeConsoleIo();
            io.interactive = true;
            io.suggestAnswer = "Bil[31ming";

            expect(await runGenerator(CommandCreateCommand, { name: "send-emails" }, io)).toBe(0);

            expect(io.suggestCalls).toHaveLength(1);
            expect(io.suggestCalls[0]?.suggestions).toEqual(["Alpha", "Bil[31ming"]);

            for (const suggestion of io.suggestCalls[0]?.suggestions ?? [])
            {
                expect(suggestion).not.toContain("\x1b");
            }

            const rawTargetPath = `modules/${controlByteModuleName}/Interface/Commands/SendEmailsCommand.ts`;

            expect(await Bun.file(joinPath(tempBasePath, rawTargetPath)).exists()).toBe(true);
            expect(directoryExists("modules/Bil[31ming")).toBe(false);
            expect(directoryExists("modules/Alpha/Interface")).toBe(false);
        });

        test("with no modules at all and no --shared, the generator fails loud telling the user to create a module first", async () => {
            await shapeAsVoltisApp([]);

            const error = await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "send-emails" },
                CommandFailedError
            );

            expect(error.message).toContain("No modules exist under modules/ yet.");
            expect(error.exitCode).toBe(1);
        });

        test("a --module value that matches no discovered module fails loud listing the modules that do exist — including traversal-shaped values", async () => {
            await shapeAsVoltisApp(["Billing"]);

            const ghostError = await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "send-emails", module: "Ghost" },
                CommandFailedError
            );

            expect(ghostError.message).toContain("Module 'Ghost' does not exist under modules/.");
            expect(ghostError.message).toContain("Available modules: Billing.");

            // A path-traversal-shaped module name is rejected by the same
            // membership check, so nothing can be written outside the app root.
            await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "send-emails", module: "../Escape" },
                CommandFailedError
            );

            expect(await Bun.file(joinPath(dirnamePath(tempBasePath), "Escape", "Interface", "Commands", "SendEmailsCommand.ts")).exists()).toBe(false);
        });

        test("a missing --module in a module-less app names the real problem — no modules — not an unknown module", async () => {
            await shapeAsVoltisApp([]);

            const error = await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "send-emails", module: "Ghost" },
                CommandFailedError
            );

            expect(error.message).toContain("Module 'Ghost' does not exist under modules/.");
            expect(error.message).toContain("No modules exist yet — create the module directory first.");
        });
    });

    describe("preconditions fail before any filesystem work", () => {
        test("a working directory that is not a Voltis app root throws NotAVoltisAppRootError from handle()", async () => {
            // tempBasePath is a bare directory — no package.json, no bootstrap/App.ts.
            const error = await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "send-emails", module: "Billing" },
                NotAVoltisAppRootError
            );

            expect(error.code).toBe("not-a-voltis-app-root");
            expect(error.message).toContain(tempBasePath);
        });

        test("an underivable name is rejected by InvalidGeneratorNameError before module resolution or any write", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const error = await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "2fast", module: "Billing" },
                InvalidGeneratorNameError,
                io
            );

            expect(error.message).toContain("Cannot derive a class name from '2fast'");
            expect(io.startedTaskTitles).toEqual([]);
            expect(directoryExists("modules/Billing/Interface/Commands")).toBe(false);
        });

        test("a module directory that is not a clean identifier still yields a valid literal command name in the stub", async () => {
            // Directory names are only membership-checked, never shaped —
            // a quote or space in one must not reach defineSignature(...)
            // and emit a stub that cannot compile.
            await shapeAsVoltisApp(['Bil"li ng']);

            const exitCode = await runGenerator(CommandCreateCommand, { name: "send-emails", module: 'Bil"li ng' });

            expect(exitCode).toBe(0);

            const generatedSource = await readGeneratedFile('modules/Bil"li ng/Interface/Commands/SendEmailsCommand.ts');

            expect(generatedSource).toContain("defineSignature('bil-li-ng:send-emails')");
        });

        test("a suffix-only name is rejected before any write — 'create:command command' must not emit defineSignature('')", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const error = await runGeneratorExpectingError(
                CommandCreateCommand,
                { name: "command", module: "Billing" },
                InvalidGeneratorNameError,
                io
            );

            expect(error.message).toContain("names only the artefact type");
            expect(io.startedTaskTitles).toEqual([]);
            expect(directoryExists("modules/Billing/Interface/Commands")).toBe(false);
        });

        test("an omitted name argument is rejected as an empty name, not written as an empty class", async () => {
            await shapeAsVoltisApp(["Billing"]);

            const error = await runGeneratorExpectingError(
                CommandCreateCommand,
                { module: "Billing" },
                InvalidGeneratorNameError
            );

            expect(error.message).toContain("Cannot derive a class name from ''");
        });
    });

    describe("a custom generator written against voltis/console's exports", () => {
        test("writes into its own targetDirectory() under its derived class name, names the file with its artefactLabel(), and prints its steps under its own nextStepsLead()", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const exitCode = await runGenerator(DomainExceptionCreateCommand, { name: "insufficient-stock", module: "Billing" }, io);

            expect(exitCode).toBe(0);

            const targetRelativePath = "modules/Billing/Domain/Exceptions/InsufficientStockException.ts";
            const generated = await readGeneratedFile(targetRelativePath);

            expect(generated).toContain("export class InsufficientStockException extends DomainException");
            expectParsesAsTypeScript(generated);
            expect(io.successLines).toEqual([`Domain exception created: ${targetRelativePath}`]);
            expect(io.commandHintLeads).toEqual(["Next steps:"]);
            expect(io.commandHints).toEqual([
                "Throw InsufficientStockException from the aggregate whose rule it guards",
                "Map it to a response where the interface layer handles exceptions",
            ]);
        });

        test("its deriveClassName() override refuses the name that would shadow its own base with the exported InvalidGeneratorNameError and its own guidance, before any write", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const error = await runGeneratorExpectingError(
                DomainExceptionCreateCommand,
                { name: "domain", module: "Billing" },
                consoleBarrel.InvalidGeneratorNameError,
                io
            );

            expect(error.code).toBe("invalid-generator-name");
            expect(error.message).toBe(
                "Cannot derive a class name from 'domain'. 'domain' would name the class DomainException, the base it extends. " +
                "Name the rule that was broken (e.g. 'InsufficientStock')."
            );
            expect(io.startedTaskTitles).toEqual([]);
            expect(directoryExists("modules/Billing/Domain/Exceptions")).toBe(false);
        });

        test("the base's name rules still run first — the artefact word alone is refused with the base's guidance, not the override's", async () => {
            await shapeAsVoltisApp(["Billing"]);

            const error = await runGeneratorExpectingError(
                DomainExceptionCreateCommand,
                { name: "exception", module: "Billing" },
                consoleBarrel.InvalidGeneratorNameError
            );

            expect(error.message).toContain("'exception' names only the artefact type — nothing remains once the 'Exception' suffix is applied.");
            expect(error.message).not.toContain("the base it extends");
        });

        test("an existing target without --force is refused with the exported GeneratorTargetExistsError, and the file is untouched", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const existingContents = "// original contents — must survive\n";
            const targetRelativePath = "modules/Billing/Domain/Exceptions/InsufficientStockException.ts";
            await writeFixtureFile(joinPath(tempBasePath, targetRelativePath), existingContents);

            const error = await runGeneratorExpectingError(
                DomainExceptionCreateCommand,
                { name: "insufficient-stock", module: "Billing" },
                consoleBarrel.GeneratorTargetExistsError
            );

            expect(error.targetPath).toBe(targetRelativePath);
            expect(error.message).toBe(`'${targetRelativePath}' already exists. Pass --force to overwrite it.`);
            expect(await readGeneratedFile(targetRelativePath)).toBe(existingContents);
        });

        test("a run outside an app root is refused with the exported NotAVoltisAppRootError", async () => {
            // tempBasePath is a bare directory — no package.json, no bootstrap/App.ts.
            const error = await runGeneratorExpectingError(
                DomainExceptionCreateCommand,
                { name: "insufficient-stock", module: "Billing" },
                consoleBarrel.NotAVoltisAppRootError
            );

            expect(error.message).toBe(
                `'${tempBasePath}' does not look like a Voltis application root ` +
                "(expected a package.json and a bootstrap/App.ts). Run generators from your app's root directory."
            );
        });

        test("a stub token its stubTokens() never supplies is refused with the exported StubRenderingError, before any write", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const error = await runGeneratorExpectingError(
                UnrenderableDomainExceptionCreateCommand,
                { name: "insufficient-stock", module: "Billing" },
                consoleBarrel.StubRenderingError,
                io
            );

            expect(error.message).toBe(
                "Stub rendering is missing values for: ticketReference. " +
                "Every {{ token }} in a stub template must have a matching token entry."
            );
            expect(io.startedTaskTitles).toEqual([]);
            expect(directoryExists("modules/Billing/Domain/Exceptions")).toBe(false);
        });

        test("a targetDirectory() that climbs out of modules/ is refused with the exported GeneratorPathEscapeError, before any write", async () => {
            await shapeAsVoltisApp(["Billing"]);
            const io = new FakeConsoleIo();

            const error = await runGeneratorExpectingError(
                EscapingDomainExceptionCreateCommand,
                { name: "insufficient-stock", module: "Billing" },
                consoleBarrel.GeneratorPathEscapeError,
                io
            );

            expect(error.message).toBe(
                `Refusing to generate '${joinPath(tempBasePath, "config", "InsufficientStockException.ts")}' — it resolves outside ` +
                `'${joinPath(tempBasePath, "modules")}'. Generated artefacts must stay inside the application tree they target.`
            );
            expect(io.startedTaskTitles).toEqual([]);
            expect(directoryExists("config")).toBe(false);
        });
    });

    describe("generated stubs type-check against the real framework surface", () => {
        // The parse checks above cannot see the type-level contracts the
        // stubs rest on — `type CartService = object;` satisfying the slot's
        // `ServiceType extends {}`, the `lifetime` marker inferring its
        // LITERAL so `forFacade`'s per-primitive option accepts it, every
        // import actually existing on `voltis/container`; for the table
        // stubs, `idPrimaryKey()` / `uuidPrimaryKey()` and `...timestamps()`
        // spreading into `table()`'s column map, every import actually
        // existing on `voltis/database`; for the repository stubs, the
        // import of a generated declaration through `@modules/*` or
        // `@shared/*`, and each class satisfying the template's real shared
        // `TableRepository` or `AggregateRepository` base over a root that
        // extends its real `AggregateRoot`; for the resource stubs, a table's
        // row or the placeholder alias satisfying `voltis/http`'s `Resource`,
        // with both kinds of row going into `make()`. One real `tsc` run over a rendered stub
        // per family pins all of it: break any of those contracts and this
        // case shows the compiler's own diagnostics. Slow-gated for its
        // real-compiler wall clock; CI's `:slow` suites always run it.
        slowTest("every stub family compiles clean under the userland compiler settings", async () => {
            await shapeAsVoltisApp(["Billing"]);

            const facadeVariants = [
                { values: { name: "cart", module: "Billing" }, file: "Cart.ts" },
                { values: { name: "wallet", module: "Billing", helper: true }, file: "Wallet.ts" },
                { values: { name: "visit", module: "Billing", "request-scoped": true }, file: "Visit.ts" },
                { values: { name: "trace", module: "Billing", "request-scoped": true, helper: true }, file: "Trace.ts" },
            ] as const;

            const tableVariants = [
                { values: { name: "users", module: "Billing" }, path: "modules/Billing/Infrastructure/Persistence/Schema/UsersTable.ts" },
                {
                    values: { name: "audit-log", module: "Billing", uuid: true },
                    path: "modules/Billing/Infrastructure/Persistence/Schema/AuditLogTable.ts",
                },
                { values: { name: "audit-log", shared: true }, path: "shared/Infrastructure/Persistence/Schema/AuditLogTable.ts" },
            ] as const;

            // Each imports a declaration generated above.
            const repositoryVariants = [
                { values: { name: "user", module: "Billing", table: "users" }, path: "modules/Billing/Infrastructure/Persistence/UserRepository.ts" },
                {
                    values: { name: "audit-entry", module: "Billing", table: "audit-log" },
                    path: "modules/Billing/Infrastructure/Persistence/AuditEntryRepository.ts",
                },
                {
                    values: { name: "audit-entry", shared: true, table: "audit-log" },
                    path: "shared/Infrastructure/Persistence/AuditEntryRepository.ts",
                },
            ] as const;

            const aggregateRepositoryVariants = [
                {
                    values: { name: "member", module: "Billing", table: "members", aggregate: true },
                    path: "modules/Billing/Infrastructure/Persistence/MemberRepository.ts",
                },
            ] as const;

            const resourceVariants = [
                { values: { name: "member", module: "Billing", table: "members" }, path: "modules/Billing/Interface/Resources/MemberResource.ts" },
                { values: { name: "invoice", module: "Billing" }, path: "modules/Billing/Interface/Resources/InvoiceResource.ts" },
            ] as const;

            const placeholderRepositoryPath = "modules/Billing/Infrastructure/Persistence/TagRepository.ts";
            const placeholderAggregateRepositoryPath = "modules/Billing/Infrastructure/Persistence/AccountRepository.ts";

            // The bases the repository stubs extend, as the template ships them.
            const templateSharedPaths = [
                "shared/Domain/AggregateRoot.ts",
                "shared/Infrastructure/Persistence/AggregateRepository.ts",
                "shared/Infrastructure/Persistence/TableRepository.ts",
            ] as const;

            // Files an app writes by hand: the roots the aggregate stubs
            // import, and a table whose insert shape has a required column,
            // so the stub's toRow() is checked against a shape a number
            // cannot fill.
            const handWrittenSourcesByPath: Record<string, string> = {
                "modules/Billing/Infrastructure/Persistence/Schema/MembersTable.ts":
                    "import { idPrimaryKey, table, varchar } from 'voltis/database';\n\n" +
                    "export const members = table('members', {\n    id: idPrimaryKey(),\n    email: varchar(255),\n});\n",
                "modules/Billing/Domain/Entities/Member.ts":
                    "import { AggregateRoot } from '@shared/Domain/AggregateRoot';\n\nexport class Member extends AggregateRoot<number>\n{\n}\n",
                "modules/Billing/Domain/Entities/Account.ts":
                    "import { AggregateRoot } from '@shared/Domain/AggregateRoot';\n\nexport class Account extends AggregateRoot<number>\n{\n}\n",
                // A repository's tracked row and the query builder's row both go
                // into a --table resource, as its stub's comment says.
                "modules/Billing/Interface/Resources/memberResourceUsage.ts":
                    "import type { InferRow, MutableRow } from 'voltis/database';\n" +
                    "import type { members } from '@modules/Billing/Infrastructure/Persistence/Schema/MembersTable';\n" +
                    "import { MemberResource } from '@modules/Billing/Interface/Resources/MemberResource';\n\n" +
                    "export const fromRepository = (row: MutableRow<typeof members>) => MemberResource.make(row);\n" +
                    "export const fromBuilder = (row: InferRow<typeof members>) => MemberResource.make(row);\n",
            };

            const stubFilesByRelativePath: Record<string, string> = {};

            for (const facadeVariant of facadeVariants)
            {
                expect(await runGenerator(FacadeCreateCommand, facadeVariant.values)).toBe(0);

                const relativePath = `modules/Billing/Interface/Facades/${facadeVariant.file}`;
                stubFilesByRelativePath[relativePath] = await readGeneratedFile(relativePath);
            }

            for (const tableVariant of tableVariants)
            {
                expect(await runGenerator(TableCreateCommand, tableVariant.values)).toBe(0);

                stubFilesByRelativePath[tableVariant.path] = await readGeneratedFile(tableVariant.path);
            }

            for (const repositoryVariant of repositoryVariants)
            {
                expect(await runGenerator(RepositoryCreateCommand, repositoryVariant.values)).toBe(0);

                stubFilesByRelativePath[repositoryVariant.path] = await readGeneratedFile(repositoryVariant.path);
            }

            for (const resourceVariant of resourceVariants)
            {
                expect(await runGenerator(ResourceCreateCommand, resourceVariant.values)).toBe(0);

                stubFilesByRelativePath[resourceVariant.path] = await readGeneratedFile(resourceVariant.path);
            }

            for (const aggregateRepositoryVariant of aggregateRepositoryVariants)
            {
                expect(await runGenerator(RepositoryCreateCommand, aggregateRepositoryVariant.values)).toBe(0);

                stubFilesByRelativePath[aggregateRepositoryVariant.path] = await readGeneratedFile(aggregateRepositoryVariant.path);
            }

            // The stubs without --table, their TODO done the shortest way —
            // the import bound to the placeholder's own name — so the
            // import is pinned as the only thing each lacks.
            const placeholderTableImport =
                "import { users as table } from '@modules/Billing/Infrastructure/Persistence/Schema/UsersTable';\n";

            expect(await runGenerator(RepositoryCreateCommand, { name: "tag", module: "Billing" })).toBe(0);
            expect(await runGenerator(RepositoryCreateCommand, { name: "account", module: "Billing", aggregate: true })).toBe(0);

            for (const placeholderPath of [placeholderRepositoryPath, placeholderAggregateRepositoryPath])
            {
                stubFilesByRelativePath[placeholderPath] = placeholderTableImport + await readGeneratedFile(placeholderPath);
            }

            for (const templateSharedPath of templateSharedPaths)
            {
                stubFilesByRelativePath[templateSharedPath] = await readFile(
                    new URL(`../../../../../../create-voltis/template/${templateSharedPath}`, import.meta.url),
                    "utf-8"
                );
            }

            Object.assign(stubFilesByRelativePath, handWrittenSourcesByPath);

            // Every family rides one compiler run: the map carries every
            // rendered stub, so a regression in any surface fails here.
            expect(Object.keys(stubFilesByRelativePath)).toHaveLength(
                facadeVariants.length +
                tableVariants.length +
                repositoryVariants.length +
                aggregateRepositoryVariants.length +
                resourceVariants.length +
                [placeholderRepositoryPath, placeholderAggregateRepositoryPath].length +
                templateSharedPaths.length +
                Object.keys(handWrittenSourcesByPath).length
            );

            const checkResult = await new GeneratedStubTypeChecker().check(stubFilesByRelativePath);

            if (checkResult.outcome === "failed")
            {
                throw new Error(`Generated stubs failed to type-check:\n${checkResult.diagnostics}`);
            }

            expect(checkResult.outcome).toBe("clean");
        }, 180_000);

        slowTest("the checker itself fails loud on a type-broken stub — the compile run really covers the stub sources", async () => {
            // The clean case above is only trustworthy if this harness CAN
            // fail: a misconfigured temp project that compiled nothing
            // would report every stub clean forever. Recreate the exact
            // drift the parse check cannot see — the placeholder alias
            // widened to `unknown`, which no longer satisfies the slot's
            // `ServiceType extends {}` — and require the compiler to
            // attribute the error to the stub file.
            await shapeAsVoltisApp(["Billing"]);

            expect(await runGenerator(FacadeCreateCommand, { name: "cart", module: "Billing" })).toBe(0);

            const generated = await readGeneratedFile("modules/Billing/Interface/Facades/Cart.ts");

            expect(generated).toContain("type CartService = object;");

            const brokenStub = generated.replace("type CartService = object;", "type CartService = unknown;");
            const checkResult = await new GeneratedStubTypeChecker().check({
                "modules/Billing/Interface/Facades/Cart.ts": brokenStub,
            });

            if (checkResult.outcome !== "failed")
            {
                throw new Error("Expected the type-broken stub to fail the compile, but the checker reported clean.");
            }

            // The compiler attributes the failure to the stub file, and the
            // error is the constraint violation itself (TS2344: 'unknown'
            // does not satisfy '{}') — not a config or resolution error
            // masquerading as coverage.
            expect(checkResult.diagnostics).toContain("Cart.ts");
            expect(checkResult.diagnostics).toContain("error TS2344");
        }, 180_000);
    });
});
