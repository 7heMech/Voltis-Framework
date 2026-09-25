import { describe, expect, test } from "bun:test";

import { ConfigNotBootstrappedError } from "@voltis/modules/Config/ConfigNotBootstrappedError";
import { EnvAccessError } from "@voltis/modules/Config/EnvAccessError";
import { BootlessAccessErrorSignatures } from "@voltis/modules/Console/SchemaValidation/BootlessAccessErrorSignatures";
import { GlobalServiceNotBoundError } from "@voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import { SlotSealedError } from "@voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";
import { NoActiveRequestScopeError } from "@voltis/modules/Container/RequestScope/Errors/NoActiveRequestScopeError";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DATABASE_SERVICE_LABEL = "DB.* / db() / DatabaseManager";
const DATABASE_BOOT_HINT =
    "was used before the Database module finished its boot. " +
    "Read it from a handler, a command or a module's boot() hook, never at module scope.";

/**
 * Runs the action and hands back whatever it threw — any value, not
 * only an `Error`, because `needsApplication()` takes `unknown` and a
 * module evaluation can throw a string, a number, or nothing typed at
 * all. An action that returns normally fails the test loud, so a case
 * can never pass on a fixture that forgot to throw.
 */
function captureThrownValue(action: () => void): unknown
{
    try
    {
        action();
    }
    catch (thrownValue)
    {
        return thrownValue;
    }

    throw new Error("Expected the action to throw, but it returned normally.");
}

function buildDatabaseSlotError(): GlobalServiceNotBoundError
{
    return new GlobalServiceNotBoundError({
        serviceLabel: DATABASE_SERVICE_LABEL,
        bootHint: DATABASE_BOOT_HINT,
    });
}

// A userland facade's own subclass of the slot error — the shape a
// bespoke accessor reaches for when it wants a more specific class.
class CartFacadeNotBoundError extends GlobalServiceNotBoundError
{
    public static override readonly displayName: string = "CartFacadeNotBoundError";

    public constructor()
    {
        super({
            serviceLabel: "Cart.*",
            bootHint: "was used before the Cart module finished its boot.",
        });
        this.name = "CartFacadeNotBoundError";
    }
}

class StrictEnvAccessError extends EnvAccessError
{
    public static readonly displayName: string = "StrictEnvAccessError";

    public constructor(variableName: string)
    {
        super(variableName);
        this.name = "StrictEnvAccessError";
    }
}

class RepositoryNotBootstrappedError extends ConfigNotBootstrappedError
{
    public static override readonly displayName: string = "RepositoryNotBootstrappedError";

    public constructor()
    {
        super("config");
        this.name = "RepositoryNotBootstrappedError";
    }
}

function buildSchemaDefinitionError(): SchemaDefinitionError
{
    return new SchemaDefinitionError(
        "properties 'a' and 'b' both map to the column 'dup'",
        { tableName: "broken", columnName: "dup" }
    );
}

function buildNoActiveRequestScopeError(): NoActiveRequestScopeError
{
    return new NoActiveRequestScopeError({ accessDescription: "Visit.current()" });
}

function buildSlotSealedError(): SlotSealedError
{
    return new SlotSealedError({
        serviceLabel: DATABASE_SERVICE_LABEL,
        attemptedAction: "bind",
        slotKind: "GlobalServiceSlot",
    });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("BootlessAccessErrorSignatures", () => {
    describe("needsApplication() — the errors a module-scope read of runtime state throws when nothing is booted", () => {
        test.each<[string, () => unknown]>([
            ["a GlobalServiceNotBoundError from a facade read on an unbound slot", () => buildDatabaseSlotError()],
            ["an EnvAccessError from env() outside the config-loading phase", () => new EnvAccessError("APP_KEY")],
            ["a ConfigNotBootstrappedError for config() read before the repository was published", () => new ConfigNotBootstrappedError("config")],
            ["a ConfigNotBootstrappedError for env() read before the validated env was published", () => new ConfigNotBootstrappedError("env")],
        ])("recognises %s", (_label, createError) => {
            expect(BootlessAccessErrorSignatures.needsApplication(createError())).toBe(true);
        });

        test.each<[string, () => unknown]>([
            ["a userland subclass of GlobalServiceNotBoundError", () => new CartFacadeNotBoundError()],
            ["a subclass of EnvAccessError", () => new StrictEnvAccessError("DB_URL")],
            ["a subclass of ConfigNotBootstrappedError", () => new RepositoryNotBootstrappedError()],
        ])("recognises %s — the match walks the prototype chain, so a more specific class still carries the signature", (_label, createError) => {
            const error = createError();

            // The subclass is a genuine descendant of its bootless base,
            // so this is the prototype-chain claim and not a re-run of
            // the base-class row above.
            expect(
                error instanceof GlobalServiceNotBoundError
                || error instanceof EnvAccessError
                || error instanceof ConfigNotBootstrappedError
            ).toBe(true);

            expect(BootlessAccessErrorSignatures.needsApplication(error)).toBe(true);
        });

        test("the recognised classes are exactly the three a bootless read throws — each holds its own field, so none is a rename of another", () => {
            const slotError = buildDatabaseSlotError();
            const envError = new EnvAccessError("APP_KEY");
            const configError = new ConfigNotBootstrappedError("config");

            expect(slotError.serviceLabel).toBe(DATABASE_SERVICE_LABEL);
            expect(envError.variableName).toBe("APP_KEY");
            expect(configError.helperName).toBe("config");

            expect(slotError instanceof EnvAccessError).toBe(false);
            expect(slotError instanceof ConfigNotBootstrappedError).toBe(false);
            expect(envError instanceof ConfigNotBootstrappedError).toBe(false);

            for (const recognisedError of [slotError, envError, configError])
            {
                expect(BootlessAccessErrorSignatures.needsApplication(recognisedError)).toBe(true);
            }
        });
    });

    describe("needsApplication() — the match is by class, never by message text", () => {
        test("a plain Error carrying the exact config() bootstrapping text is not recognised", () => {
            const signatureText = new ConfigNotBootstrappedError("config").message;
            const impostor = new Error(signatureText);

            // The fixture really is the signature's own text, byte for
            // byte — the refusal below is about the class alone.
            expect(signatureText).toContain("config() was called before the Config module finished bootstrapping");
            expect(impostor.message).toBe(signatureText);

            expect(BootlessAccessErrorSignatures.needsApplication(impostor)).toBe(false);
        });

        test("a plain Error carrying the exact env() outside-the-loading-phase text is not recognised", () => {
            const signatureText = new EnvAccessError("APP_KEY").message;
            const impostor = new Error(signatureText);

            expect(signatureText).toContain("env('APP_KEY') was called outside the config-loading phase");
            expect(impostor.message).toBe(signatureText);

            expect(BootlessAccessErrorSignatures.needsApplication(impostor)).toBe(false);
        });

        test("a plain object whose name says EnvAccessError is not recognised", () => {
            const impostor = { name: "EnvAccessError", message: "env('APP_KEY') was called outside the config-loading phase." };

            expect(impostor.name).toBe(new EnvAccessError("APP_KEY").name);

            expect(BootlessAccessErrorSignatures.needsApplication(impostor)).toBe(false);
        });

        test("a real Error whose name and field are forged to look like an EnvAccessError is not recognised", () => {
            const genuine = new EnvAccessError("APP_KEY");
            const forged = Object.assign(new Error(genuine.message), {
                name: "EnvAccessError",
                variableName: "APP_KEY",
            });

            expect(forged.name).toBe(genuine.name);
            expect(forged.message).toBe(genuine.message);
            expect(forged.variableName).toBe(genuine.variableName);

            expect(BootlessAccessErrorSignatures.needsApplication(forged)).toBe(false);
        });

        test("an EnvAccessError that crossed a structured-clone boundary arrives as a plain Error and is not recognised", () => {
            // Serialising an Error keeps its message but not its class:
            // a signature that came back through a worker or a message
            // port is a plain Error, and a clone that lost its class
            // cannot pass a class-identity match.
            const genuine = new EnvAccessError("APP_KEY");
            const cloned: Error = structuredClone(genuine);

            expect(cloned.constructor).toBe(Error);
            expect(cloned.name).toBe("Error");
            expect(cloned.message).toBe(genuine.message);

            expect(BootlessAccessErrorSignatures.needsApplication(cloned)).toBe(false);
        });

        test("a GlobalServiceNotBoundError whose service label carries an escape sequence is still recognised — the recogniser never reads the text", () => {
            const serviceLabel = "DB.* / db()\x1b[31m";

            expect(serviceLabel.charCodeAt(11)).toBe(0x1b);

            const error = new GlobalServiceNotBoundError({
                serviceLabel: serviceLabel,
                bootHint: DATABASE_BOOT_HINT,
            });

            expect(BootlessAccessErrorSignatures.needsApplication(error)).toBe(true);
        });

        test("an EnvAccessError for a variable name carrying NUL and DEL is still recognised — the recogniser never reads the text", () => {
            const variableName = "APP\x00KEY\x7F";

            expect(variableName.charCodeAt(3)).toBe(0);
            expect(variableName.charCodeAt(7)).toBe(0x7f);

            const error = new EnvAccessError(variableName);

            expect(error.variableName).toBe(variableName);
            expect(BootlessAccessErrorSignatures.needsApplication(error)).toBe(true);
        });
    });

    describe("needsApplication() — errors from the same boundaries that are not a bootless signature", () => {
        test("a SchemaDefinitionError is not recognised — a wrong declaration is an import failure, not a missing application", () => {
            const error = buildSchemaDefinitionError();

            expect(error.tableName).toBe("broken");
            expect(error.message).toContain("Invalid schema definition for table 'broken'");

            expect(BootlessAccessErrorSignatures.needsApplication(error)).toBe(false);
        });

        test("a NoActiveRequestScopeError is not recognised — a missing request frame is a scope problem, not a missing application", () => {
            const error = buildNoActiveRequestScopeError();

            expect(error.accessDescription).toBe("Visit.current()");
            expect(error.message).toContain("was called outside an active request scope");

            expect(BootlessAccessErrorSignatures.needsApplication(error)).toBe(false);
        });

        test("a SlotSealedError is not recognised — a sealed slot means an application is serving, the opposite of bootless", () => {
            const error = buildSlotSealedError();

            expect(error.slotKind).toBe("GlobalServiceSlot");
            expect(error.attemptedAction).toBe("bind");
            expect(error.message).toContain("while the application is serving");

            expect(BootlessAccessErrorSignatures.needsApplication(error)).toBe(false);
        });
    });

    describe("needsApplication() — values that are not errors at all", () => {
        test.each<[string, unknown]>([
            ["null", null],
            ["undefined", undefined],
            ["a string", "not even an error"],
            ["an empty string", ""],
            ["a boolean", false],
            ["a number", 42],
            ["NaN", Number.NaN],
            ["an empty array", []],
            ["an empty object", {}],
            ["an object with no prototype", Object.create(null)],
        ])("%s is not recognised", (_label, thrownValue) => {
            expect(BootlessAccessErrorSignatures.needsApplication(thrownValue)).toBe(false);
        });

        test("a thrown number captured from a failing action is not recognised", () => {
            const thrownValue = captureThrownValue(() => {
                throw 42;
            });

            expect(thrownValue).toBe(42);
            expect(BootlessAccessErrorSignatures.needsApplication(thrownValue)).toBe(false);
        });

        test("a thrown string captured from a failing action is not recognised", () => {
            const thrownValue = captureThrownValue(() => {
                throw "not even an error";
            });

            expect(thrownValue).toBe("not even an error");
            expect(BootlessAccessErrorSignatures.needsApplication(thrownValue)).toBe(false);
        });

        test("a thrown undefined is captured as a throw, not mistaken for a normal return, and is not recognised", () => {
            const thrownValue = captureThrownValue(() => {
                throw undefined;
            });

            expect(thrownValue).toBeUndefined();
            expect(BootlessAccessErrorSignatures.needsApplication(thrownValue)).toBe(false);
        });
    });

    describe("displayName", () => {
        test("the recogniser carries an explicit displayName, so a diagnostic can name it after a minifier mangles the class", () => {
            expect(BootlessAccessErrorSignatures.displayName).toBe("BootlessAccessErrorSignatures");
        });
    });
});
