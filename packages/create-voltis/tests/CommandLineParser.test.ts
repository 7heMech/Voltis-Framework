import { describe, expect, test } from "bun:test";

import { CommandLineParser } from "../src/CommandLineParser";

/**
 * How `create-voltis` reads its command line. A mistyped option must be
 * refused rather than taken for the project's name, or the command would
 * make a folder called `--no-instal`, so every refusal is pinned by the
 * reason it gives.
 */

describe("CommandLineParser", () =>
{
    test("with nothing given, asks for a create with no name, an install, and the default voltis entry", () =>
    {
        expect(CommandLineParser.parse([])).toEqual({ kind: "create", projectName: null, shouldInstall: true, voltisSource: null });
    });

    test("takes the one argument that is not an option as the project's name", () =>
    {
        expect(CommandLineParser.parse(["my-app"])).toEqual({ kind: "create", projectName: "my-app", shouldInstall: true, voltisSource: null });
    });

    test.each([
        ["after the name", ["my-app", "--no-install"]],
        ["before the name", ["--no-install", "my-app"]],
    ])("reads --no-install %s", (_, commandLineArguments) =>
    {
        expect(CommandLineParser.parse(commandLineArguments)).toEqual({ kind: "create", projectName: "my-app", shouldInstall: false, voltisSource: null });
    });

    test.each([
        ["as the next argument", ["my-app", "--voltis", "../voltis-0.1.0.tgz"]],
        ["after an equals sign", ["my-app", "--voltis=../voltis-0.1.0.tgz"]],
    ])("reads --voltis's value %s", (_, commandLineArguments) =>
    {
        expect(CommandLineParser.parse(commandLineArguments)).toEqual({
            kind: "create",
            projectName: "my-app",
            shouldInstall: true,
            voltisSource: "../voltis-0.1.0.tgz",
        });
    });

    test.each([
        ["--help"],
        ["-h"],
    ])("%s asks for the help, whatever else is given", (helpOption) =>
    {
        expect(CommandLineParser.parse(["my-app", helpOption, "--no-install"])).toEqual({ kind: "help" });
    });

    test.each([
        ["--version"],
        ["-v"],
    ])("%s asks for the version", (versionOption) =>
    {
        expect(CommandLineParser.parse([versionOption])).toEqual({ kind: "version" });
    });

    describe("refuses", () =>
    {
        test.each([
            ["at the end of the line", ["my-app", "--voltis"]],
            ["empty after an equals sign", ["my-app", "--voltis="]],
        ])("--voltis with no value %s", (_, commandLineArguments) =>
        {
            expect(CommandLineParser.parse(commandLineArguments)).toEqual({
                kind: "refused",
                reason: "--voltis needs a value: a version of voltis, or the path of a packed voltis file.",
            });
        });

        test("--voltis given twice", () =>
        {
            expect(CommandLineParser.parse(["my-app", "--voltis", "0.1.0", "--voltis=0.1.1"])).toEqual({
                kind: "refused",
                reason: "--voltis was given more than once.",
            });
        });

        test.each([
            ["a mistyped option", "--no-instal"],
            ["a short option it does not have", "-x"],
            ["an option of another command", "--force"],
        ])("%s, naming it, rather than taking it for a name", (_, unknownOption) =>
        {
            expect(CommandLineParser.parse([unknownOption, "my-app"])).toEqual({
                kind: "refused",
                reason: `'${unknownOption}' is not an option of this command. Run it with --help to see its options.`,
            });
        });

        test("a second name, naming both", () =>
        {
            expect(CommandLineParser.parse(["my-app", "other-app"])).toEqual({
                kind: "refused",
                reason: "One project name can be given, and two were: 'my-app' and 'other-app'.",
            });
        });
    });
});
