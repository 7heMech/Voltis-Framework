import { describe, expect, test } from "bun:test";

import { ProjectName } from "../src/ProjectName";

/**
 * The rule a project's name is held to. The name becomes a folder, a
 * package's name and a value written into `.env.example` and two
 * TypeScript files without escaping, so the rule is what keeps a path,
 * an option, a quote or a control character out of all of them.
 */

function acceptedName(givenName: string): ProjectName
{
    const reading = ProjectName.read(givenName);

    if (reading.outcome === "refused")
    {
        throw new Error(`Expected '${givenName}' to be accepted, and it was refused: ${reading.reason}`);
    }

    return reading.value;
}

describe("ProjectName", () =>
{
    test.each([
        ["my-app"],
        ["MyApp"],
        ["app_1"],
        ["1st-app"],
        ["my.app"],
        ["a"],
        ["a".repeat(ProjectName.MAXIMUM_LENGTH)],
    ])("accepts '%s', keeping it as it was given", (givenName) =>
    {
        expect(acceptedName(givenName).value).toBe(givenName);
    });

    test("gives the package's name in lower case, as npm requires, and keeps the case of the name itself", () =>
    {
        const projectName = acceptedName("My.App_2");

        expect(projectName.packageName).toBe("my.app_2");
        expect(projectName.value).toBe("My.App_2");
    });

    test.each([
        ["nothing", ""],
        ["the current folder", "."],
        ["the parent folder", ".."],
        ["a hidden folder", ".app"],
        ["a name that reads as an option", "-app"],
        ["a name starting with an underscore", "_app"],
        ["a space", "my app"],
        ["a path", "apps/my-app"],
        ["a path out of the folder", "../my-app"],
        ["a backslash", "my\\app"],
        ["a quote", "my\"app"],
        ["an apostrophe", "my'app"],
        ["a dollar sign", "my$app"],
        ["an accented letter", "café"],
        ["an emoji", "app\u{1F642}"],
        ["a NUL", "my\x00app"],
        ["a newline", "my\napp"],
        ["an escape character", "my\x1B[31mapp"],
        ["a right-to-left override", "my\u202Eapp"],
    ])("refuses %s, with the rule", (_, givenName) =>
    {
        expect(ProjectName.read(givenName)).toEqual({
            outcome: "refused",
            reason: `'${givenName}' cannot be a project's name. ${ProjectName.RULE}`,
        });
    });

    test("refuses a name longer than npm allows for a package, by its length rather than its characters", () =>
    {
        expect(ProjectName.read("a".repeat(ProjectName.MAXIMUM_LENGTH + 1))).toEqual({
            outcome: "refused",
            reason: "A project's name is at most 214 characters long, and this one is 215.",
        });
    });
});
