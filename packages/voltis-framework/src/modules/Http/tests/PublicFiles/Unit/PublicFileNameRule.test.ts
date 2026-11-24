import { describe, expect, test } from "bun:test";

import { PublicFileNameRule } from "@voltis/modules/Http/PublicFiles/PublicFileNameRule";

/**
 * The name rule is the second guard on what the public folder serves:
 * the scan already leaves out names that start with a dot, and this
 * rule is asked about every path the scan returns as well, so `.env`,
 * `.git/` and the like are never served on the scanner's word alone.
 * Only a `.well-known` folder directly inside the public folder is let
 * through, and the rule holds again for every name below it.
 */
describe("PublicFileNameRule.isServable()", () =>
{
    test.each([
        ["a plain file", "a.txt"],
        ["a nested file", "img/logo.png"],
        ["a name holding glob characters", "star*.txt"],
        ["a file directly in .well-known", ".well-known/security.txt"],
        ["a file nested under .well-known", ".well-known/sub/deep.txt"],
        ["dots inside names", "a.b/c.d"],
        ["a dot at the end of a name", "end."],
    ])("serves %s: %j", (_label, relativePath) =>
    {
        expect(PublicFileNameRule.isServable(relativePath)).toBe(true);
    });

    test.each([
        ["a dotfile at the top", ".env"],
        ["a file in a dot folder at the top", ".hidden/x.txt"],
        ["a file in a nested dot folder", "img/.cache/x.png"],
        ["a nested dotfile", "img/.gitkeep"],
        ["a dotfile inside .well-known", ".well-known/.dot"],
        ["a file in a dot folder inside .well-known", ".well-known/.inner/x.txt"],
        ["a deep dot folder under .well-known", ".well-known/sub/.git/config"],
        ["a lone .well-known, which would be a file of that name", ".well-known"],
        ["a .well-known that is not directly inside the folder", "sub/.well-known/x.txt"],
        ["another case of .well-known", ".Well-Known/x.txt"],
        ["a .. name", ".."],
        ["a .. segment", "a/../b"],
        ["a leading . segment", "./a"],
        ["a . segment inside", "a/./b"],
        ["an empty path", ""],
        ["a leading /", "/a.txt"],
        ["an empty name between two slashes", "a//b"],
        ["a trailing /", "a/"],
    ])("refuses %s: %j", (_label, relativePath) =>
    {
        expect(PublicFileNameRule.isServable(relativePath)).toBe(false);
    });
});
