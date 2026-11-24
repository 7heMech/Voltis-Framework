import { describe, expect, test } from "bun:test";

import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { UnsafeAttributeNames } from "@voltis/modules/View/Escaping/UnsafeAttributeNames";

/**
 * The attributes a browser runs as script or reads as markup or style,
 * which take no value from a template and no name from a set of
 * attributes. The compiler and `attributes()` both ask this one class,
 * so a name it missed would be missed by both.
 */
describe("UnsafeAttributeNames", () =>
{
    test.each([
        ["onclick", TemplatePositionReason.EventHandlerAttribute],
        ["onload", TemplatePositionReason.EventHandlerAttribute],
        ["on", TemplatePositionReason.EventHandlerAttribute],
        ["onanything-made-up", TemplatePositionReason.EventHandlerAttribute],
        ["style", TemplatePositionReason.StyleAttribute],
        ["srcset", TemplatePositionReason.SrcsetAttribute],
        ["imagesrcset", TemplatePositionReason.SrcsetAttribute],
        ["srcdoc", TemplatePositionReason.SrcdocAttribute],
    ])("%s is refused as %s", (name, reason) =>
    {
        expect(UnsafeAttributeNames.reasonFor(name)).toBe(reason);
    });

    test.each(["href", "title", "class", "data-on", "aria-label", "styles", "srcsets"])(
        "%s is not one of them",
        (name) =>
        {
            expect(UnsafeAttributeNames.reasonFor(name)).toBeNull();
        }
    );
});
