import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import { ConsoleConfigMissingError } from "@voltis/modules/Console/Config/ConsoleConfigMissingError";
import { CommandFailedError } from "@voltis/modules/Console/Errors/CommandFailedError";
import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";
import { DuplicateCommandNameError } from "@voltis/modules/Console/Errors/DuplicateCommandNameError";
import { DuplicateEnvKeyError } from "@voltis/modules/Console/Errors/DuplicateEnvKeyError";
import { EnvFileMissingError } from "@voltis/modules/Console/Errors/EnvFileMissingError";
import { GeneratorPathEscapeError } from "@voltis/modules/Console/Errors/GeneratorPathEscapeError";
import { GeneratorTargetExistsError } from "@voltis/modules/Console/Errors/GeneratorTargetExistsError";
import { InvalidEnvKeyError } from "@voltis/modules/Console/Errors/InvalidEnvKeyError";
import { InvalidExitCodeError } from "@voltis/modules/Console/Errors/InvalidExitCodeError";
import { InvalidGeneratorNameError } from "@voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { InvalidSignatureDefinitionError } from "@voltis/modules/Console/Errors/InvalidSignatureDefinitionError";
import { NonInteractivePromptError } from "@voltis/modules/Console/Errors/NonInteractivePromptError";
import { NotAVoltisAppRootError } from "@voltis/modules/Console/Errors/NotAVoltisAppRootError";
import { PromptCancelledError } from "@voltis/modules/Console/Errors/PromptCancelledError";
import { StubRenderingError } from "@voltis/modules/Console/Errors/StubRenderingError";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

// ---------------------------------------------------------------------------
// The contract table — one entry per concrete console error class
// ---------------------------------------------------------------------------

type ConsoleErrorClass = (abstract new (...constructorArguments: never[]) => ConsoleError) & {
    readonly displayName: string;
};

type ErrorContractEntry = {
    readonly errorClass: ConsoleErrorClass;
    /** The class name exactly as written in source — displayName and instance.name must both match it. */
    readonly expectedName: string;
    /** The stable machine-readable identifier the subclass commits to via `code`. */
    readonly expectedCode: string;
    readonly create: () => ConsoleError;
    /** Null for classes whose constructor takes no options bag (no cause channel). */
    readonly createWithCause: ((cause: Error) => ConsoleError) | null;
};

const errorContractEntries: readonly ErrorContractEntry[] = [
    {
        errorClass: CommandFailedError,
        expectedName: "CommandFailedError",
        expectedCode: "command-failed",
        create: () => new CommandFailedError("Deployment failed.", 7),
        createWithCause: (cause) => new CommandFailedError("Deployment failed.", 7, { cause: cause }),
    },
    {
        errorClass: DuplicateCommandNameError,
        expectedName: "DuplicateCommandNameError",
        expectedCode: "duplicate-command-name",
        create: () => new DuplicateCommandNameError("email:send", "modules/A/SendCommand.ts", "modules/B/SendCommand.ts"),
        createWithCause: (cause) => new DuplicateCommandNameError("email:send", "a.ts", "b.ts", { cause: cause }),
    },
    {
        errorClass: DuplicateEnvKeyError,
        expectedName: "DuplicateEnvKeyError",
        expectedCode: "duplicate-env-key",
        create: () => new DuplicateEnvKeyError("APP_KEY", "/srv/app/.env"),
        createWithCause: (cause) => new DuplicateEnvKeyError("APP_KEY", "/srv/app/.env", { cause: cause }),
    },
    {
        errorClass: EnvFileMissingError,
        expectedName: "EnvFileMissingError",
        expectedCode: "env-file-missing",
        create: () => new EnvFileMissingError("/srv/app/.env"),
        createWithCause: (cause) => new EnvFileMissingError("/srv/app/.env", { cause: cause }),
    },
    {
        errorClass: GeneratorPathEscapeError,
        expectedName: "GeneratorPathEscapeError",
        expectedCode: "generator-path-escape",
        create: () => new GeneratorPathEscapeError("/tmp/evil/x.ts", "/srv/app"),
        createWithCause: (cause) => new GeneratorPathEscapeError("/tmp/evil/x.ts", "/srv/app", { cause: cause }),
    },
    {
        errorClass: GeneratorTargetExistsError,
        expectedName: "GeneratorTargetExistsError",
        expectedCode: "generator-target-exists",
        create: () => new GeneratorTargetExistsError("/srv/app/modules/Billing/Interface/Controllers/InvoiceController.ts"),
        createWithCause: (cause) => new GeneratorTargetExistsError("/srv/app/x.ts", { cause: cause }),
    },
    {
        errorClass: InvalidGeneratorNameError,
        expectedName: "InvalidGeneratorNameError",
        expectedCode: "invalid-generator-name",
        create: () => new InvalidGeneratorNameError("123-not-a-class"),
        createWithCause: (cause) => new InvalidGeneratorNameError("123-not-a-class", { cause: cause }),
    },
    {
        errorClass: InvalidEnvKeyError,
        expectedName: "InvalidEnvKeyError",
        expectedCode: "invalid-env-key",
        create: () => new InvalidEnvKeyError("MY KEY", "/srv/app/.env"),
        createWithCause: (cause) => new InvalidEnvKeyError("MY KEY", "/srv/app/.env", { cause: cause }),
    },
    {
        errorClass: InvalidExitCodeError,
        expectedName: "InvalidExitCodeError",
        expectedCode: "invalid-exit-code",
        create: () => new InvalidExitCodeError("Command 'DeployCommand.handle()' returned an invalid exit code (256) — exit codes must be integers from 0 to 255."),
        createWithCause: (cause) => new InvalidExitCodeError("Invalid exit code.", { cause: cause }),
    },
    {
        errorClass: InvalidSignatureDefinitionError,
        expectedName: "InvalidSignatureDefinitionError",
        expectedCode: "invalid-signature-definition",
        create: () => new InvalidSignatureDefinitionError("Duplicate field name 'user'."),
        createWithCause: (cause) => new InvalidSignatureDefinitionError("Duplicate field name 'user'.", { cause: cause }),
    },
    {
        errorClass: NonInteractivePromptError,
        expectedName: "NonInteractivePromptError",
        expectedCode: "non-interactive-prompt",
        create: () => new NonInteractivePromptError("the 'user' argument"),
        createWithCause: (cause) => new NonInteractivePromptError("the 'user' argument", { cause: cause }),
    },
    {
        errorClass: NotAVoltisAppRootError,
        expectedName: "NotAVoltisAppRootError",
        expectedCode: "not-a-voltis-app-root",
        create: () => new NotAVoltisAppRootError("/srv/somewhere-else"),
        createWithCause: (cause) => new NotAVoltisAppRootError("/srv/somewhere-else", { cause: cause }),
    },
    {
        errorClass: PromptCancelledError,
        expectedName: "PromptCancelledError",
        expectedCode: "prompt-cancelled",
        create: () => new PromptCancelledError(),
        createWithCause: null,
    },
    {
        errorClass: StubRenderingError,
        expectedName: "StubRenderingError",
        expectedCode: "stub-rendering-failed",
        create: () => new StubRenderingError(["className", "namespace"]),
        createWithCause: (cause) => new StubRenderingError(["className"], { cause: cause }),
    },
    {
        errorClass: ConsoleConfigMissingError,
        expectedName: "ConsoleConfigMissingError",
        expectedCode: "console-config-missing",
        create: () => new ConsoleConfigMissingError("console.banner"),
        createWithCause: (cause) => new ConsoleConfigMissingError("console.banner", { cause: cause }),
    },
];

/**
 * Every class in the contract table that lives in the Errors/ directory
 * (ConsoleConfigMissingError lives in Config/ and is listed separately).
 */
const expectedErrorsDirectoryFiles: readonly string[] = [
    "CommandFailedError.ts",
    "ConsoleError.ts",
    "DuplicateCommandNameError.ts",
    "DuplicateEnvKeyError.ts",
    "EnvFileMissingError.ts",
    "GeneratorPathEscapeError.ts",
    "GeneratorTargetExistsError.ts",
    "InvalidEnvKeyError.ts",
    "InvalidExitCodeError.ts",
    "InvalidGeneratorNameError.ts",
    "InvalidSignatureDefinitionError.ts",
    "NonInteractivePromptError.ts",
    "NotAVoltisAppRootError.ts",
    "PromptCancelledError.ts",
    "StubRenderingError.ts",
];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Console error contracts", () => {
    describe("the ConsoleError base", () => {
        test("declares a displayName static naming the class as written", () => {
            expect(ConsoleError.displayName).toBe("ConsoleError");
        });
    });

    describe("every concrete console error honours the shared contract", () => {
        for (const entry of errorContractEntries)
        {
            describe(entry.expectedName, () => {
                test("declares a static displayName exactly matching its class name as written", () => {
                    expect(entry.errorClass.displayName).toBe(entry.expectedName);
                    // The static must be the class's OWN, not inherited from
                    // ConsoleError — an inherited displayName would make
                    // minified diagnostics name the base instead of the subclass.
                    expect(Object.hasOwn(entry.errorClass, "displayName")).toBe(true);
                });

                test("extends ConsoleError (and therefore Error) so family-wide handler registrations match it", () => {
                    const instance = entry.create();

                    expect(instance).toBeInstanceOf(entry.errorClass);
                    expect(instance).toBeInstanceOf(ConsoleError);
                    expect(instance).toBeInstanceOf(Error);
                });

                test("sets instance.name to the class name, overriding the base constructor's 'ConsoleError'", () => {
                    expect(entry.create().name).toBe(entry.expectedName);
                });

                test(`commits to the stable machine-readable code '${entry.expectedCode}'`, () => {
                    expect(entry.create().code).toBe(entry.expectedCode);
                });

                test("carries a non-empty human-readable message", () => {
                    expect(entry.create().message.length).toBeGreaterThan(0);
                });

                if (entry.createWithCause !== null)
                {
                    const createWithCause = entry.createWithCause;

                    test("threads options.cause through to the standard Error cause channel", () => {
                        const rootCause = new Error("the underlying failure");

                        expect(createWithCause(rootCause).cause).toBe(rootCause);
                    });
                }
            });
        }
    });

    describe("special payloads", () => {
        test("PromptCancelledError carries exit code 130 (128 + SIGINT) and the cancellation message", () => {
            const error = new PromptCancelledError();

            expect(error.exitCode).toBe(130);
            expect(error.message).toBe("Prompt cancelled by user.");
        });

        test("CommandFailedError carries the exit code it was constructed with", () => {
            expect(new CommandFailedError("Nope.", 7).exitCode).toBe(7);
        });

        test("CommandFailedError defaults its exit code to 1 (ExitCode.Failure)", () => {
            expect(new CommandFailedError("Nope.").exitCode).toBe(ExitCode.Failure);
        });

        test("DuplicateEnvKeyError exposes the key and tells the operator to de-duplicate before retrying", () => {
            const error = new DuplicateEnvKeyError("APP_KEY", "/srv/app/.env");

            expect(error.key).toBe("APP_KEY");
            expect(error.message).toContain("'APP_KEY' appears more than once in '/srv/app/.env'");
            expect(error.message).toContain("Remove the duplicate line(s)");
        });

        test("EnvFileMissingError exposes the path and carries the copy-the-example recovery step, offering no flag of its own", () => {
            const error = new EnvFileMissingError("/srv/app/.env");

            expect(error.filePath).toBe("/srv/app/.env");
            expect(error.message).toBe("No .env file found at '/srv/app/.env'. Copy the example file first (cp .env.example .env).");
        });

        test("EnvFileMissingError appends the alternative its command passes, beside the copy step", () => {
            const error = new EnvFileMissingError("/srv/app/.env", { alternative: "use --show to print a key without writing anything" });

            expect(error.message).toBe("No .env file found at '/srv/app/.env'. Copy the example file first (cp .env.example .env), or use --show to print a key without writing anything.");
        });

        test("DuplicateCommandNameError exposes the command name and names both declaring sources", () => {
            const error = new DuplicateCommandNameError("email:send", "modules/A/Send.ts", "modules/B/Send.ts");

            expect(error.commandName).toBe("email:send");
            expect(error.message).toContain("modules/A/Send.ts");
            expect(error.message).toContain("modules/B/Send.ts");
        });

        test("GeneratorTargetExistsError exposes the target path and points at --force", () => {
            const error = new GeneratorTargetExistsError("/srv/app/x.ts");

            expect(error.targetPath).toBe("/srv/app/x.ts");
            expect(error.message).toContain("--force");
        });

        test("InvalidGeneratorNameError echoes the rejected raw name so the operator sees what failed", () => {
            expect(new InvalidGeneratorNameError("123-bad").message).toContain("'123-bad'");
        });

        test("NotAVoltisAppRootError names the path that failed the app-root check", () => {
            expect(new NotAVoltisAppRootError("/srv/elsewhere").message).toContain("'/srv/elsewhere'");
        });

        test("NonInteractivePromptError names the prompt subject and the --no-interaction escape hatch", () => {
            const error = new NonInteractivePromptError("the 'user' argument");

            expect(error.message).toContain("the 'user' argument");
            expect(error.message).toContain("--no-interaction");
        });

        test("StubRenderingError lists every missing token in declaration order", () => {
            expect(new StubRenderingError(["className", "namespace"]).message)
                .toContain("missing values for: className, namespace");
        });

        test("InvalidSignatureDefinitionError carries the authored message through unchanged", () => {
            expect(new InvalidSignatureDefinitionError("Duplicate field name 'user'.").message)
                .toBe("Duplicate field name 'user'.");
        });

        test("ConsoleConfigMissingError exposes the missing key and points at config/console.ts", () => {
            const error = new ConsoleConfigMissingError("console.banner");

            expect(error.missingKey).toBe("console.banner");
            expect(error.message).toContain("'console.banner'");
            expect(error.message).toContain("config/console.ts");
        });
    });

    describe("drift guard — the Errors/ directory and this contract table stay in lockstep", () => {
        test("the Errors/ directory contains exactly the files this suite covers — a new error class must be added here", () => {
            const errorsDirectoryPath = fileURLToPath(new URL("../../Errors", import.meta.url));
            const actualFiles = readdirSync(errorsDirectoryPath)
                .filter((fileName) => fileName.endsWith(".ts"))
                .sort();

            expect(actualFiles).toEqual([...expectedErrorsDirectoryFiles].sort());
        });

        test("every Errors/ class except the abstract base has a contract entry", () => {
            const coveredNames = new Set(errorContractEntries.map((entry) => entry.expectedName));
            const errorsDirectoryClassNames = expectedErrorsDirectoryFiles
                .map((fileName) => fileName.replace(/\.ts$/, ""))
                .filter((className) => className !== "ConsoleError");

            for (const className of errorsDirectoryClassNames)
            {
                expect(coveredNames.has(className)).toBe(true);
            }

            // The table covers the Errors/ directory plus ConsoleConfigMissingError.
            expect(errorContractEntries).toHaveLength(errorsDirectoryClassNames.length + 1);
        });
    });
});
