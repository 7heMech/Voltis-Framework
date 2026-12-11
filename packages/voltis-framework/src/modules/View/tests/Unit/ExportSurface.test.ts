import { describe, expect, test } from "bun:test";

import * as viewBarrel from "#voltis/modules/View/main";
import type { AttributeMap, AttributeSet, StackOutlet, Template, TrustedHtml } from "#voltis/modules/View/main";

/**
 * `voltis/view`, the View module's public surface: the base a view
 * extends, the tag and `raw()`, the renderer and the sanitiser an
 * application may inject, the policy it builds, and the error family.
 * The compiler, the render pass, the asset classes, the framework module
 * and the brands' own classes stay off it.
 */
describe("voltis/view export surface", () =>
{
    test("the runtime surface is exactly the deliberate public API: an addition or a leak fails here", () =>
    {
        expect(Object.keys(viewBarrel).sort()).toEqual([
            "AssetEntryNotFoundError",
            "AssetManifestInvalidError",
            "AssetManifestMissingError",
            "HtmlSanitiser",
            "InvalidAttributeNameError",
            "InvalidRawHtmlError",
            "InvalidRenderResultError",
            "InvalidRenderableError",
            "InvalidSanitisationPolicyError",
            "InvalidSanitiserInputError",
            "InvalidStyleDeclarationError",
            "JsonDataBlockError",
            "SanitisationPolicy",
            "TemplatePositionError",
            "UnrenderableValueError",
            "View",
            "ViewError",
            "ViewHelperUnavailableError",
            "ViewKindMismatchError",
            "ViewNestingError",
            "ViewRenderer",
            "ViewStackError",
            "html",
            "raw",
        ]);
    });

    test("the classes a value is marked with are exported as types only, so an application cannot make one", () =>
    {
        const typeOnly: readonly (keyof typeof viewBarrel | string)[] = ["Template", "TrustedHtml", "AttributeSet", "StackOutlet", "TemplateCompiler", "ViewRenderPass", "AssetTagRenderer", "AssetManifest", "ViewFrameworkModule"];

        for (const name of typeOnly)
        {
            expect(Object.hasOwn(viewBarrel, name)).toBe(false);
        }

        // The types are still there to annotate with.
        const annotated: readonly [Template | null, TrustedHtml | null, AttributeSet | null, StackOutlet | null, AttributeMap | null] = [null, null, null, null, null];

        expect(annotated).toHaveLength(5);
    });
});
