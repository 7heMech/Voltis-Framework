import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { AuthConfigMissingError } from "#voltis/modules/Auth/Errors/AuthConfigMissingError";
import { StarterConfigFile } from "#voltis/modules/Config/StarterConfigFile";
import { ConsoleConfigMissingError } from "#voltis/modules/Console/Config/ConsoleConfigMissingError";
import { DatabaseConfigMissingError } from "#voltis/modules/Database/Errors/DatabaseConfigMissingError";
import { DateTimeConfigMissingError } from "#voltis/modules/DateTime/Errors/DateTimeConfigMissingError";
import { EncryptionConfigMissingError } from "#voltis/modules/Encryption/Errors/EncryptionConfigMissingError";
import { HashingConfigMissingError } from "#voltis/modules/Hashing/Errors/HashingConfigMissingError";
import { HttpConfigMissingError } from "#voltis/modules/Http/Config/HttpConfigMissingError";
import { CorsConfigMissingError } from "#voltis/modules/Http/Cors/CorsConfigMissingError";
import { LoggingConfigMissingError } from "#voltis/modules/Logging/Config/LoggingConfigMissingError";
import { MailConfigMissingError } from "#voltis/modules/Mail/Errors/MailConfigMissingError";
import { PaginationConfigMissingError } from "#voltis/modules/Pagination/Errors/PaginationConfigMissingError";
import { QueueConfigMissingError } from "#voltis/modules/Queue/Errors/QueueConfigMissingError";
import { SessionConfigMissingError } from "#voltis/modules/Session/Errors/SessionConfigMissingError";
import { AppConfigMissingError } from "#voltis/modules/System/Config/AppConfigMissingError";
import { ValidationConfigMissingError } from "#voltis/modules/Validation/Config/ValidationConfigMissingError";

/**
 * Every error that refuses a boot for a missing config file, or a
 * missing setting in one, as its reader meets it. The reader has an
 * installed application, so each message must end by saying where a
 * complete copy of its own file is, through `StarterConfigFile`, and no
 * shipped file may point a reader at the starter's folder in this
 * repository, which an installed application does not have. A new
 * config-missing error is found by its file name, so it fails here
 * until it ends the same way and joins the list below.
 */

type ConfigMissingErrorCase = {
    /** The error's file, by its path from the modules folder. */
    readonly sourcePath: string;

    /** The config file the error is about, by its name inside the `config/` folder. */
    readonly configFileName: string;

    readonly construct: () => Error;
};

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * The starter's folder named anywhere but inside a web address, where
 * it follows a `/`, as it does in the address `StarterConfigFile` gives.
 */
const STARTER_FOLDER_OUTSIDE_AN_ADDRESS = /(?<!\/)packages\/create-voltis\/template/u;

const CONFIG_MISSING_ERRORS: readonly ConfigMissingErrorCase[] = [
    { sourcePath: "Auth/Errors/AuthConfigMissingError.ts", configFileName: "auth.ts", construct: () => new AuthConfigMissingError("auth.pages") },
    { sourcePath: "Console/Config/ConsoleConfigMissingError.ts", configFileName: "console.ts", construct: () => new ConsoleConfigMissingError("console.commands") },
    { sourcePath: "Database/Errors/DatabaseConfigMissingError.ts", configFileName: "database.ts", construct: () => new DatabaseConfigMissingError("database.default") },
    { sourcePath: "DateTime/Errors/DateTimeConfigMissingError.ts", configFileName: "datetime.ts", construct: () => new DateTimeConfigMissingError("datetime.iso") },
    { sourcePath: "Encryption/Errors/EncryptionConfigMissingError.ts", configFileName: "encryption.ts", construct: () => new EncryptionConfigMissingError("encryption.default") },
    { sourcePath: "Hashing/Errors/HashingConfigMissingError.ts", configFileName: "hashing.ts", construct: () => new HashingConfigMissingError("hashing.default") },
    { sourcePath: "Http/Config/HttpConfigMissingError.ts", configFileName: "http.ts", construct: () => new HttpConfigMissingError() },
    { sourcePath: "Http/Cors/CorsConfigMissingError.ts", configFileName: "cors.ts", construct: () => new CorsConfigMissingError() },
    { sourcePath: "Logging/Config/LoggingConfigMissingError.ts", configFileName: "logging.ts", construct: () => new LoggingConfigMissingError() },
    { sourcePath: "Mail/Errors/MailConfigMissingError.ts", configFileName: "mail.ts", construct: () => new MailConfigMissingError("mail.default") },
    { sourcePath: "Pagination/Errors/PaginationConfigMissingError.ts", configFileName: "pagination.ts", construct: () => new PaginationConfigMissingError("pagination.maxSize") },
    { sourcePath: "Queue/Errors/QueueConfigMissingError.ts", configFileName: "queue.ts", construct: () => new QueueConfigMissingError("queue.default") },
    { sourcePath: "Session/Errors/SessionConfigMissingError.ts", configFileName: "session.ts", construct: () => new SessionConfigMissingError("session.driver") },
    { sourcePath: "System/Config/AppConfigMissingError.ts", configFileName: "app.ts", construct: () => new AppConfigMissingError("app.port") },
    { sourcePath: "Validation/Config/ValidationConfigMissingError.ts", configFileName: "validation.ts", construct: () => new ValidationConfigMissingError("validation.messages") },
];

/** Every shipped source file under the modules folder: no test, no test helper. */
function shippedSourceFiles(): readonly string[]
{
    return readdirSync(MODULES_ROOT, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
        .map((entry) => joinPath(entry.parentPath, entry.name).slice(MODULES_ROOT.length))
        .filter((relativePath) => relativePath.includes("/tests/") === false && relativePath.startsWith("Testing/") === false)
        .sort();
}

describe("the errors that refuse a boot for a missing config file or setting", () =>
{
    test.each(CONFIG_MISSING_ERRORS.map((errorCase) => [errorCase.sourcePath, errorCase] as const))(
        "%s ends by saying where a complete copy of its own config file is",
        (_sourcePath, errorCase) =>
        {
            expect(errorCase.construct().message).toEndWith(StarterConfigFile.whereToFind(errorCase.configFileName));
        }
    );

    test("the list above holds every config-missing error the modules ship, so a new one cannot be left out", () =>
    {
        const errorFiles = shippedSourceFiles().filter((relativePath) => relativePath.endsWith("ConfigMissingError.ts"));

        expect(errorFiles).toEqual(CONFIG_MISSING_ERRORS.map((errorCase) => errorCase.sourcePath).sort());
    });
});

describe("the starter's folder in the repository", () =>
{
    test("is named by no shipped file, but inside the address the shared sentences give", () =>
    {
        const filesNamingIt = shippedSourceFiles().filter(
            (relativePath) => STARTER_FOLDER_OUTSIDE_AN_ADDRESS.test(readFileSync(joinPath(MODULES_ROOT, relativePath), "utf-8"))
        );

        // The address names the folder, and the scan leaves it alone.
        expect(STARTER_FOLDER_OUTSIDE_AN_ADDRESS.test(StarterConfigFile.REPOSITORY_FOLDER_ADDRESS)).toBe(false);
        expect(StarterConfigFile.REPOSITORY_FOLDER_ADDRESS).toContain("packages/create-voltis/template");
        expect(filesNamingIt).toEqual([]);
    });
});
