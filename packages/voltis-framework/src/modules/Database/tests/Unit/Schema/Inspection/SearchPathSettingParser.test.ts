import { describe, expect, test } from "bun:test";

import { SearchPathSettingParser } from "@voltis/modules/Database/Schema/Inspection/SearchPathSettingParser";

/**
 * The search path a session holds, read back from the text Postgres writes
 * it as. An install refuses when the first schema the path names is one
 * Postgres passes over, so reading a name wrong would either refuse a path
 * that is right, or let a mistyped schema send a table somewhere else. The
 * live tier pins these readings against the text Postgres writes.
 */
describe("SearchPathSettingParser.schemaNamesOf()", () =>
{
    test("Postgres's default path reads as $user, then public", () =>
    {
        expect(SearchPathSettingParser.schemaNamesOf("\"$user\", public")).toEqual(["$user", "public"]);
    });

    test("names without quotes are read in order, with the spaces around them left out", () =>
    {
        expect(SearchPathSettingParser.schemaNamesOf("  app ,public,  archive  ")).toEqual(["app", "public", "archive"]);
    });

    test("a quoted name keeps its capitals, its spaces and a comma inside it, and a doubled quote reads as one quote", () =>
    {
        expect(SearchPathSettingParser.schemaNamesOf("\"My \"\"App\"\", Schema\", public")).toEqual(["My \"App\", Schema", "public"]);
    });

    test("a name without quotes is lowercased, A to Z only, as Postgres lowercases it", () =>
    {
        expect(SearchPathSettingParser.schemaNamesOf("App, PUBLIC, Ärger")).toEqual(["app", "public", "Ärger"]);
    });

    test("a quoted name holding characters outside the Basic Multilingual Plane is read whole", () =>
    {
        const schemaNames = SearchPathSettingParser.schemaNamesOf("\"app 🙂\", public");

        expect(schemaNames).toEqual(["app 🙂", "public"]);
        expect(schemaNames[0]?.length).toBe(6);
    });

    test("an empty setting, or one of spaces alone, names no schema", () =>
    {
        expect(SearchPathSettingParser.schemaNamesOf("")).toEqual([]);
        expect(SearchPathSettingParser.schemaNamesOf("   ")).toEqual([]);
    });

    test("an empty pair of quotes names no schema", () =>
    {
        expect(SearchPathSettingParser.schemaNamesOf("\"\", public")).toEqual(["public"]);
    });

    test("a quote left open runs to the end of the setting, since Postgres never writes one", () =>
    {
        expect(SearchPathSettingParser.schemaNamesOf("public, \"app, x")).toEqual(["public", "app, x"]);
    });
});
