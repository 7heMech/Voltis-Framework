import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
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
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import { GeneratedStubTypeChecker } from "@voltis/modules/Testing/Internal/TypeScript/GeneratedStubTypeChecker";

const slowTest = test.skipIf(slowTestsEnabled() === false);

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
                        description: "The table name in any case (users, CalendarEvents, calendar-events)",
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
            "a multi-word name in any case (%j) writes CalendarEventsTable.ts declaring calendarEvents over the snake_case 'calendar_events'",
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
        // existing on `voltis/database`. One real `tsc` run over a rendered
        // stub per family pins all of it: break any of those contracts and
        // this case shows the compiler's own diagnostics. Slow-gated for
        // its real-compiler wall clock; CI's `:slow` suites always run it.
        slowTest("every stub family compiles clean under the userland compiler settings", async () => {
            await shapeAsVoltisApp(["Billing"]);

            const facadeVariants = [
                { values: { name: "cart", module: "Billing" }, file: "Cart.ts" },
                { values: { name: "wallet", module: "Billing", helper: true }, file: "Wallet.ts" },
                { values: { name: "visit", module: "Billing", "request-scoped": true }, file: "Visit.ts" },
                { values: { name: "trace", module: "Billing", "request-scoped": true, helper: true }, file: "Trace.ts" },
            ] as const;

            const tableVariants = [
                { values: { name: "users", module: "Billing" }, file: "UsersTable.ts" },
                { values: { name: "audit-log", module: "Billing", uuid: true }, file: "AuditLogTable.ts" },
            ] as const;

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

                const relativePath = `modules/Billing/Infrastructure/Persistence/Schema/${tableVariant.file}`;
                stubFilesByRelativePath[relativePath] = await readGeneratedFile(relativePath);
            }

            // Both families ride one compiler run: the map carries every
            // rendered stub, so a regression in either surface fails here.
            expect(Object.keys(stubFilesByRelativePath)).toHaveLength(facadeVariants.length + tableVariants.length);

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
