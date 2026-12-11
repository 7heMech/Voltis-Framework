import { describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { phraseTsQuery } from "#voltis/modules/Database/Query/Helpers/phraseTsQuery";
import { plainTsQuery } from "#voltis/modules/Database/Query/Helpers/plainTsQuery";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { tsHeadline } from "#voltis/modules/Database/Query/Helpers/tsHeadline";
import { tsQuery } from "#voltis/modules/Database/Query/Helpers/tsQuery";
import { tsRank } from "#voltis/modules/Database/Query/Helpers/tsRank";
import { tsRankCd } from "#voltis/modules/Database/Query/Helpers/tsRankCd";
import { tsvector } from "#voltis/modules/Database/Schema/Helpers/tsvector";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { webSearchTsQuery } from "#voltis/modules/Database/Query/Helpers/webSearchTsQuery";

/**
 * Full text. `matches(text)` is deliberately the SAFE default: a
 * search string is user input, so it parses through `websearch`,
 * which never raises a syntax error on garbage. `tsQuery()` is the
 * strict parser, for a query the application composed itself.
 *
 * The configuration a search parses under matters as much as the
 * parser: a column indexed under `'english'` and searched under the
 * session's default stems differently and quietly finds nothing.
 */

const bareDocuments = table("documents", { body: tsvector(), title: text() });

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the call to throw QueryBuildError, but it returned");
}

describe("the full-text expressions", () => {
    describe("matches()", () => {
        test("a plain search string parses through websearch — the parser that never raises on garbage", () => {
            expect(users.search.matches("cats and dogs").node).toMatchObject({
                kind: "binary",
                operator: "@@",
                right: { kind: "tsquery", parser: "websearch_to_tsquery", text: { kind: "bind", value: "cats and dogs" } },
            });
        });

        test("the column's DECLARED configuration is carried into the query, so a search agrees with the index", () => {
            expect(users.search.matches("cats").node).toMatchObject({
                right: { kind: "tsquery", configuration: "english" },
            });
        });

        test("a column declaring no configuration leaves it null, and the session default decides", () => {
            expect(bareDocuments.body.matches("cats").node).toMatchObject({
                right: { kind: "tsquery", configuration: null },
            });
        });

        test("an explicit query expression is used as given, configuration and parser included", () => {
            expect(users.search.matches(tsQuery("simple", "cat & dog") as never).node).toMatchObject({
                right: { kind: "tsquery", parser: "to_tsquery", configuration: "simple" },
            });
        });
    });

    describe("the query parsers", () => {
        test.each([
            ["tsQuery", "to_tsquery", (configuration: string, search: string): { readonly node: unknown } => tsQuery(configuration, search)],
            ["plainTsQuery", "plainto_tsquery", (configuration: string, search: string): { readonly node: unknown } => plainTsQuery(configuration, search)],
            ["phraseTsQuery", "phraseto_tsquery", (configuration: string, search: string): { readonly node: unknown } => phraseTsQuery(configuration, search)],
            ["webSearchTsQuery", "websearch_to_tsquery", (configuration: string, search: string): { readonly node: unknown } => webSearchTsQuery(configuration, search)],
        ])("%s emits %p with its configuration and the search bound", (_label, parser, build) => {
            expect(build("english", "cats").node).toEqual({
                kind: "tsquery",
                parser,
                configuration: "english",
                text: { kind: "bind", value: "cats", castTo: null },
            });
        });

        test.each([
            ["tsQuery", (): unknown => tsQuery("", "cats")],
            ["plainTsQuery", (): unknown => plainTsQuery("", "cats")],
            ["webSearchTsQuery", (): unknown => webSearchTsQuery("", "cats")],
        ])("%s refuses an empty configuration rather than letting the session default take over silently", (_label, work) => {
            expect(captureQueryBuildError(work).message).toContain("a text search configuration name must be non-empty");
        });
    });

    describe("ranking and highlighting", () => {
        test("tsRank() and tsRankCd() take the vector first and the query second", () => {
            expect(tsRank(users.search, tsQuery("english", "cat")).node).toMatchObject({
                kind: "function",
                name: "ts_rank",
                arguments: [{ kind: "column", column: "search" }, { kind: "tsquery" }],
            });
            expect(tsRankCd(users.search, tsQuery("english", "cat")).node).toMatchObject({ name: "ts_rank_cd" });
        });

        test("Regression: a declared tsvector column ranks directly, and a search string parses under the column's DECLARED configuration", () => {
            // The column lens carries `configuration`, so no cast() detour is needed to rank a stored vector.
            expect(tsRank(users.search, "cats").node).toMatchObject({
                name: "ts_rank",
                arguments: [
                    { kind: "column", column: "search" },
                    { kind: "tsquery", parser: "websearch_to_tsquery", configuration: "english" },
                ],
            });
            expect(tsRankCd(users.search, "cats").node).toMatchObject({
                arguments: [{ kind: "column" }, { kind: "tsquery", configuration: "english" }],
            });
        });

        test("a tsvector column declared without a configuration ranks a search string under the session default — the same rule matches() follows", () => {
            expect(bareDocuments.body.configuration).toBeNull();
            expect(tsRank(bareDocuments.body, "cats").node).toMatchObject({
                arguments: [{ kind: "column", column: "body" }, { kind: "tsquery", configuration: null }],
            });
        });

        test("tsHeadline() takes the DOCUMENT first — it highlights text, not a vector", () => {
            expect(tsHeadline(users.email as never, tsQuery("english", "cat") as never).node).toMatchObject({
                name: "ts_headline",
                arguments: [{ kind: "column", column: "email" }, { kind: "tsquery" }],
            });
        });

        test("Regression: tsHeadline() refuses an empty or NUL-bearing configuration even beside an already-parsed query — the parser's own check was the only one", () => {
            const parsed = tsQuery("english", "cat");

            expect(captureQueryBuildError(() => tsHeadline(users.email, parsed, "")).message)
                .toContain("a text search configuration name must be non-empty");
            expect(captureQueryBuildError(() => tsHeadline(users.email, parsed, "eng\x00lish")).message)
                .toContain("a text search configuration name must be non-empty");
            expect("eng\x00lish".charCodeAt(3)).toBe(0);
        });

        test("tsHeadline() with a configuration leads with it as a regconfig bind, and parses a plain string query as web search", () => {
            expect(tsHeadline(users.email as never, "cat", "english").node).toMatchObject({
                name: "ts_headline",
                arguments: [
                    { kind: "bind", value: "english", castTo: { typeName: "regconfig" } },
                    { kind: "column", column: "email" },
                    { kind: "tsquery", parser: "websearch_to_tsquery", configuration: "english" },
                ],
            });
        });
    });
});
