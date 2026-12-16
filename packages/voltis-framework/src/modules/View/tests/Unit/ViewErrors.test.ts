import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { TemplatePositionReason } from "#voltis/modules/View/Enums/TemplatePositionReason";
import { RenderKind } from "#voltis/modules/View/Enums/RenderKind";
import { ViewStackReason } from "#voltis/modules/View/Enums/ViewStackReason";
import { AssetEntryNotFoundError } from "#voltis/modules/View/Errors/AssetEntryNotFoundError";
import { AssetManifestInvalidError } from "#voltis/modules/View/Errors/AssetManifestInvalidError";
import { AssetManifestMissingError } from "#voltis/modules/View/Errors/AssetManifestMissingError";
import { InvalidAttributeNameError } from "#voltis/modules/View/Errors/InvalidAttributeNameError";
import { InvalidRawHtmlError } from "#voltis/modules/View/Errors/InvalidRawHtmlError";
import { InvalidRenderableError } from "#voltis/modules/View/Errors/InvalidRenderableError";
import { InvalidRenderResultError } from "#voltis/modules/View/Errors/InvalidRenderResultError";
import { InvalidSanitisationPolicyError } from "#voltis/modules/View/Errors/InvalidSanitisationPolicyError";
import { InvalidStyleDeclarationError } from "#voltis/modules/View/Errors/InvalidStyleDeclarationError";
import { InvalidSanitiserInputError } from "#voltis/modules/View/Errors/InvalidSanitiserInputError";
import { JsonDataBlockError } from "#voltis/modules/View/Errors/JsonDataBlockError";
import { TemplatePositionError } from "#voltis/modules/View/Errors/TemplatePositionError";
import { UnhandledTemplateStateError } from "#voltis/modules/View/Errors/UnhandledTemplateStateError";
import { UnrenderableValueError } from "#voltis/modules/View/Errors/UnrenderableValueError";
import { ViewError } from "#voltis/modules/View/Errors/ViewError";
import { ViewHelperUnavailableError } from "#voltis/modules/View/Errors/ViewHelperUnavailableError";
import { ViewKindMismatchError } from "#voltis/modules/View/Errors/ViewKindMismatchError";
import { ViewNestingError } from "#voltis/modules/View/Errors/ViewNestingError";
import { ViewStackError } from "#voltis/modules/View/Errors/ViewStackError";
import { InvalidVitePluginOptionsError } from "#voltis/modules/View/Vite/Errors/InvalidVitePluginOptionsError";
import { ServerFileInBrowserBuildError } from "#voltis/modules/View/Vite/Errors/ServerFileInBrowserBuildError";
import { ServerImportInBrowserCodeError } from "#voltis/modules/View/Vite/Errors/ServerImportInBrowserCodeError";
import { UnusableDevelopmentServerAddressError } from "#voltis/modules/View/Vite/Errors/UnusableDevelopmentServerAddressError";

/**
 * Every error the View module throws, as a catalogue: each extends
 * `ViewError`, has a code of its own, a `displayName` and a `name` that
 * survive minification, and keeps the cause it was given. The scan of
 * the error folders means an error added without a row here fails.
 */
const CAUSE = new Error("the cause");

const CATALOGUE: readonly (readonly [fileName: string, error: ViewError & { readonly code: string }, code: string, displayName: string])[] = [
    ["AssetEntryNotFoundError", new AssetEntryNotFoundError("e", "x", { cause: CAUSE }), "view-asset-entry-not-found", "AssetEntryNotFoundError"],
    ["AssetManifestInvalidError", new AssetManifestInvalidError("/m", "x", { cause: CAUSE }), "view-asset-manifest-invalid", "AssetManifestInvalidError"],
    ["AssetManifestMissingError", new AssetManifestMissingError("/m", { cause: CAUSE }), "view-asset-manifest-missing", "AssetManifestMissingError"],
    ["InvalidAttributeNameError", new InvalidAttributeNameError("a", "x", { cause: CAUSE }), "view-invalid-attribute-name", "InvalidAttributeNameError"],
    ["InvalidRawHtmlError", new InvalidRawHtmlError("number", { cause: CAUSE }), "view-invalid-raw-html", "InvalidRawHtmlError"],
    ["InvalidRenderResultError", new InvalidRenderResultError("V", null, { cause: CAUSE }), "view-invalid-render-result", "InvalidRenderResultError"],
    ["InvalidRenderableError", new InvalidRenderableError(null, { cause: CAUSE }), "view-invalid-renderable", "InvalidRenderableError"],
    ["InvalidSanitisationPolicyError", new InvalidSanitisationPolicyError("x", { cause: CAUSE }), "view-invalid-sanitisation-policy", "InvalidSanitisationPolicyError"],
    ["InvalidStyleDeclarationError", new InvalidStyleDeclarationError("color", "x", { cause: CAUSE }), "view-invalid-style-declaration", "InvalidStyleDeclarationError"],
    ["InvalidSanitiserInputError", new InvalidSanitiserInputError("null", { cause: CAUSE }), "view-invalid-sanitiser-input", "InvalidSanitiserInputError"],
    ["JsonDataBlockError", new JsonDataBlockError("x", { cause: CAUSE }), "view-json-data-block", "JsonDataBlockError"],
    ["TemplatePositionError", new TemplatePositionError(TemplatePositionReason.TagName, "o", "n", { cause: CAUSE }), "view-template-position", "TemplatePositionError"],
    ["UnhandledTemplateStateError", new UnhandledTemplateStateError("s", "o", { cause: CAUSE }), "view-unhandled-template-state", "UnhandledTemplateStateError"],
    ["UnrenderableValueError", new UnrenderableValueError("f", "a", "o", "n", { cause: CAUSE }), "view-unrenderable-value", "UnrenderableValueError"],
    ["ViewHelperUnavailableError", new ViewHelperUnavailableError("old", "x", { cause: CAUSE }), "view-helper-unavailable", "ViewHelperUnavailableError"],
    ["ViewKindMismatchError", new ViewKindMismatchError("V", RenderKind.Mail, RenderKind.Page, { cause: CAUSE }), "view-kind-mismatch", "ViewKindMismatchError"],
    ["ViewNestingError", new ViewNestingError("o", 200, { cause: CAUSE }), "view-nesting-too-deep", "ViewNestingError"],
    ["ViewStackError", new ViewStackError(ViewStackReason.PlacedTwice, "head", "o", { cause: CAUSE }), "view-stack", "ViewStackError"],
    ["InvalidVitePluginOptionsError", new InvalidVitePluginOptionsError("x", { cause: CAUSE }), "view-invalid-vite-plugin-options", "InvalidVitePluginOptionsError"],
    ["ServerFileInBrowserBuildError", new ServerFileInBrowserBuildError("m", ".env", "assets/main.js", { cause: CAUSE }), "view-server-file-in-browser-build", "ServerFileInBrowserBuildError"],
    ["ServerImportInBrowserCodeError", new ServerImportInBrowserCodeError("m", "a.ts", "voltis/http", { cause: CAUSE }), "view-server-import-in-browser-code", "ServerImportInBrowserCodeError"],
    ["UnusableDevelopmentServerAddressError", new UnusableDevelopmentServerAddressError("http://localhost:0", "x", { cause: CAUSE }), "view-unusable-development-server-address", "UnusableDevelopmentServerAddressError"],
];

/** The error classes in a folder, by file name: every file but the base and the value-kind describer. */
function errorFilesIn(folder: string): readonly string[]
{
    return readdirSync(fileURLToPath(new URL(folder, import.meta.url)))
        .filter((fileName) => fileName.endsWith("Error.ts") && fileName !== "ViewError.ts")
        .map((fileName) => fileName.slice(0, -".ts".length));
}

describe("the View module's errors", () =>
{
    test("every error in View/Errors/ and View/Vite/Errors/ has a row in the catalogue", () =>
    {
        const scanned = [...errorFilesIn("../../Errors/"), ...errorFilesIn("../../Vite/Errors/")].sort();

        expect(scanned).toEqual(CATALOGUE.map(([fileName]) => fileName).sort());
    });

    test.each(CATALOGUE)("%s extends ViewError, with its code, a displayName and a name that match, and its cause", (fileName, error, code, displayName) =>
    {
        expect(error).toBeInstanceOf(ViewError);
        expect(error).toBeInstanceOf(Error);
        expect(error.code).toBe(code);
        expect((error.constructor as unknown as { displayName: string }).displayName).toBe(displayName);
        expect(error.name).toBe(fileName);
        expect(error.cause).toBe(CAUSE);
    });

    test("every code is unique and begins view-", () =>
    {
        const codes = CATALOGUE.map(([, , code]) => code);

        expect(new Set(codes).size).toBe(codes.length);
        expect(codes.every((code) => code.startsWith("view-"))).toBe(true);
    });
});
