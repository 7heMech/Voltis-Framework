import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PageInvariantError } from "#voltis/modules/Pagination/Errors/PageInvariantError";
import { PaginationConfigInvalidError } from "#voltis/modules/Pagination/Errors/PaginationConfigInvalidError";
import { PaginationConfigMissingError } from "#voltis/modules/Pagination/Errors/PaginationConfigMissingError";
import { PaginationError } from "#voltis/modules/Pagination/Errors/PaginationError";
import { PaginationOptionError } from "#voltis/modules/Pagination/Errors/PaginationOptionError";

/**
 * One row per concrete error class: how to construct a representative
 * instance, and the stable code it advertises. The family-wide
 * invariants below run over every row, and the completeness scan at
 * the end proves the table and the `Errors/` directory are the same
 * set — so a new class cannot land without joining the contract.
 */
type ErrorCatalogueEntry = {
    readonly className: string;
    readonly errorClass: { readonly displayName: string };
    readonly expectedCode: string;
    readonly construct: (options?: { cause?: unknown }) => PaginationError;
};

const ERROR_CATALOGUE: readonly ErrorCatalogueEntry[] = [
    {
        className: "PaginationConfigMissingError",
        errorClass: PaginationConfigMissingError,
        expectedCode: "pagination-config-missing",
        construct: (options) => new PaginationConfigMissingError("pagination.cursor", options),
    },
    {
        className: "PaginationConfigInvalidError",
        errorClass: PaginationConfigInvalidError,
        expectedCode: "pagination-config-invalid",
        construct: (options) => new PaginationConfigInvalidError("pagination.maxSize", "received 0 — use a positive whole number.", options),
    },
    {
        className: "PageInvariantError",
        errorClass: PageInvariantError,
        expectedCode: "pagination-page-invariant",
        construct: (options) => new PageInvariantError("size takes a positive safe integer — received 0", options),
    },
    {
        className: "PaginationOptionError",
        errorClass: PaginationOptionError,
        expectedCode: "pagination-option-invalid",
        construct: (options) => new PaginationOptionError("links.path", "received '//evil.example/x' — use a same-origin, path-absolute reference such as '/v2/users'.", options),
    },
];

const catalogueRows = ERROR_CATALOGUE.map(
    (entry) => [entry.className, entry] as const
);

describe("Pagination module errors", () => {
    describe("the family base — PaginationError", () => {
        test.each(catalogueRows)("%s is instanceof PaginationError, enabling one catch-all handler mapping", (_, entry) => {
            // Userland binds `{ exceptions: [PaginationError], handler: … }`
            // once; prototype-chain dispatch reaches every subclass only
            // if every subclass actually extends the family base.
            expect(entry.construct()).toBeInstanceOf(PaginationError);
        });

        test.each(catalogueRows)("%s is instanceof Error — a real JS Error subtype, not a value-object impostor", (_, entry) => {
            expect(entry.construct()).toBeInstanceOf(Error);
        });

        test("the base itself carries the minification-safe displayName", () => {
            expect(PaginationError.displayName).toBe("PaginationError");
        });
    });

    describe("displayName + name minification-safety contract", () => {
        // The exception reporter reads `name` to label log records and
        // `displayName` survives identifier-mangling production
        // bundles — both must match the class name exactly.
        test.each(catalogueRows)("%s carries the contract pair", (_, entry) => {
            expect(entry.errorClass.displayName).toBe(entry.className);
            expect(entry.construct().name).toBe(entry.className);
        });
    });

    describe("machine-readable codes are stable identifiers", () => {
        test.each(catalogueRows)("%s advertises its exact kebab-case code", (_, entry) => {
            expect(entry.construct().code).toBe(entry.expectedCode);
        });

        test("codes are unique across the family — logs and alert rules can match on them unambiguously", () => {
            const codes = ERROR_CATALOGUE.map((entry) => entry.expectedCode);

            expect(new Set(codes).size).toBe(codes.length);
        });
    });

    describe("cause chaining for diagnostic traces", () => {
        test.each(catalogueRows)("%s preserves a cause through its options", (_, entry) => {
            const cause = new Error("the originating failure");

            expect(entry.construct({ cause }).cause).toBe(cause);
        });
    });

    describe("catalogue completeness", () => {
        test("the table covers every concrete error class in the Errors/ directory — proven by scanning the real source tree, both directions", () => {
            // A literal count can only watch the table's own length — it
            // cannot see a new Errors/ file landing without a catalogue
            // row, nor tell a removed row from a removed class. Scanning
            // the directory turns the promise into the assertion: the
            // catalogue and the tree must be the SAME set, so drift in
            // either direction fails naming the class.
            const errorsDirectoryPath = fileURLToPath(new URL("../../../Errors", import.meta.url));

            const classNamesInDirectory = readdirSync(errorsDirectoryPath)
                .filter((fileName) => fileName.endsWith(".ts"))
                .map((fileName) => fileName.slice(0, -".ts".length))
                .filter((className) => className !== "PaginationError")
                .sort();

            const classNamesInCatalogue = ERROR_CATALOGUE
                .map((catalogueEntry) => catalogueEntry.className)
                .sort();

            expect(classNamesInCatalogue).toEqual(classNamesInDirectory);
        });
    });

    describe("PaginationConfigMissingError — a required key absent at boot", () => {
        test("carries the missing key and points the developer at config/pagination.ts and the template to copy", () => {
            const error = new PaginationConfigMissingError("pagination.maxSize");

            expect(error.missingKey).toBe("pagination.maxSize");
            expect(error.message).toBe(
                "Required Pagination config key 'pagination.maxSize' is not set. " +
                "The Pagination module needs a 'config/pagination.ts' file in your app, " +
                "exporting the cursor protection and the page-size default and ceiling. " +
                "Copy the template at 'packages/create-voltis/template/config/pagination.ts' " +
                "into your app's 'config/' directory and reboot."
            );
        });
    });

    describe("PaginationConfigInvalidError — a present value outside its domain", () => {
        test("carries the offending key path and points the developer at config/pagination.ts", () => {
            const error = new PaginationConfigInvalidError("pagination.cursor", "received 'sealed' — use \"encrypted\", \"signed\" or \"plain\".");

            expect(error.configKeyPath).toBe("pagination.cursor");
            expect(error.message).toBe(
                "Pagination config value 'pagination.cursor' is invalid: received 'sealed' — use \"encrypted\", \"signed\" or \"plain\". " +
                "Fix it in your app's 'config/pagination.ts' and reboot."
            );
        });
    });

    describe("PageInvariantError — the problem is carried verbatim under a fixed lead-in", () => {
        test("names what could not form a page", () => {
            expect(new PageInvariantError("a page of size 2 cannot hold 3 items").message)
                .toBe("A page cannot be built: a page of size 2 cannot hold 3 items");
        });
    });

    describe("PaginationOptionError — a call-site option outside its domain", () => {
        test("carries the option name as the caller wrote it and names it in the message", () => {
            const error = new PaginationOptionError("links.fragment", "received '#results' — a fragment carries no '#', whitespace or control character.");

            expect(error.optionName).toBe("links.fragment");
            expect(error.message).toBe(
                "Pagination option 'links.fragment' is invalid: received '#results' — a fragment carries no '#', whitespace or control character."
            );
        });
    });
});
