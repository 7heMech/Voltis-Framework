import { describe, expect, test } from "bun:test";

import { SqlLexer } from "#voltis/modules/Database/Sql/SqlLexer";
import type { SqlScanResult } from "#voltis/modules/Database/Types/SqlScanResult";

function scan(sqlText: string): SqlScanResult
{
    return new SqlLexer(sqlText).scan();
}

/** The names of every `:name` candidate the scan surfaced, in text order. */
function scannedParameterNames(sqlText: string): readonly string[]
{
    return scan(sqlText).namedParameters.map((occurrence) => occurrence.name);
}

describe("SqlLexer", () => {
    describe("named-parameter candidates and their spans", () => {
        test("a :name occurrence records its exact UTF-16 span — startIndex on the colon, endIndex one past the name", () => {
            const sqlText = "select :id from t";
            const result = scan(sqlText);

            expect(result.namedParameters).toEqual([{ name: "id", startIndex: 7, endIndex: 10 }]);
            // The span property every consumer relies on: slicing the
            // scanned text by the span yields the placeholder verbatim.
            expect(sqlText.slice(7, 10)).toBe(":id");
        });

        test("multiple candidates surface in text order, duplicates included — deduplication is the compiler's job, not the scanner's", () => {
            expect(scannedParameterNames("select :b, :a, :b from t")).toEqual(["b", "a", "b"]);
        });

        test("names follow the [A-Za-z_][A-Za-z0-9_]* charset — an underscore may lead and digits may continue", () => {
            expect(scannedParameterNames("select :_hidden, :a1b2")).toEqual(["_hidden", "a1b2"]);
        });

        test("a name stops at the first character outside its charset — ':user$name' scans as the parameter 'user'", () => {
            // `$` continues a WORD in Postgres, but never a
            // named-parameter name — the two charsets differ on purpose.
            expect(scannedParameterNames("select :user$name from t")).toEqual(["user"]);
        });

        test("a colon followed by a digit is a lone colon, never a bind — array subscripts like arr[1:2] stay untouched", () => {
            expect(scan("select arr[1:2] from t").namedParameters).toEqual([]);
        });

        test("a colon followed by a non-ASCII letter is a lone colon — ':é' is not a parameter candidate", () => {
            // The name charset is deliberately ASCII; anything else is
            // content the server will judge.
            expect(scan("select ':x', a:é from t").namedParameters).toEqual([]);
        });

        test("the documented wart: an unspaced identifier array slice arr[1:n] reads :n as a named parameter", () => {
            // Pinned AS a wart — the lexer cannot tell a slice bound
            // from a bind without parsing expression context. The
            // documented escape is spacing the slice out.
            expect(scannedParameterNames("select arr[1:n] from t")).toEqual(["n"]);
        });

        test("the documented workaround holds: the spaced slice arr[1 : n] surfaces no parameter", () => {
            expect(scan("select arr[1 : n] from t").namedParameters).toEqual([]);
        });
    });

    describe("casts and colon constructs", () => {
        test(":: is the cast operator — never a bind, even when the cast target could be a name", () => {
            const result = scan("select total::text from t");

            expect(result.namedParameters).toEqual([]);
        });

        test("a bind immediately followed by a cast records the bind once and skips the cast — ':id::int'", () => {
            expect(scannedParameterNames("select :id::int from t")).toEqual(["id"]);
        });

        test("a lone colon between spaces is plain content", () => {
            expect(scan("select a : b from t").namedParameters).toEqual([]);
        });
    });

    describe("quoted runs hide their contents", () => {
        test("a ':fake' inside a single-quoted string is not a candidate", () => {
            expect(scannedParameterNames("select ':fake' as a, :real as b")).toEqual(["real"]);
        });

        test("'' doubling keeps the string open — the candidate after the doubled quote is still inside it", () => {
            expect(scan("select 'it''s :fake here' from t").namedParameters).toEqual([]);
        });

        test("a \":fake\" inside a double-quoted identifier is not a candidate", () => {
            expect(scannedParameterNames('select ":fake" as a, :real as b')).toEqual(["real"]);
        });

        test("E'…' strings arm backslash escapes — an escaped quote cannot close the run, so ':fake' stays inside", () => {
            // The TS literal below carries `E'it\':fake'` — the
            // backslash-escaped quote must not terminate the string.
            expect(scan("select E'it\\':fake' as d").namedParameters).toEqual([]);
        });

        test("only a bare e/E word arms backslash escapes — after case'…' a backslash is plain content and the quote closes", () => {
            // `case'a\'` closes at the backslash-preceded quote because
            // plain strings know only '' doubling — so :x is OUTSIDE
            // the string and binds. The E-string sibling above proves
            // the same text stays inside when escapes are armed.
            expect(scannedParameterNames("select case'a\\' when :x then 1 end")).toEqual(["x"]);
        });

        test("B'…' bit strings fall out as plain quoted runs — their quote-escape is the same '' doubling", () => {
            expect(scannedParameterNames("select B'1010', :n from t")).toEqual(["n"]);
        });
    });

    describe("dollar constructs", () => {
        test("a $$…$$ body is a quoted run — ':fake' inside it is not a candidate", () => {
            expect(scannedParameterNames("select $$ :fake $$ as a, :real as b")).toEqual(["real"]);
        });

        test("a $tag$…$tag$ body is a quoted run closed only by its own tag", () => {
            expect(scannedParameterNames("select $tag$ :fake $tag$ as c, :real as e")).toEqual(["real"]);
        });

        test("a $$ nested inside a tagged quote does not close it — everything to the matching $tag$ stays content", () => {
            expect(scannedParameterNames("select $tag$ a $$ still inside $tag$, :real")).toEqual(["real"]);
        });

        test("tags are letters/digits/underscores with no leading digit — $my_tag1$ opens a quote", () => {
            expect(scan("select $my_tag1$ :fake $my_tag1$ from t").namedParameters).toEqual([]);
        });

        test("a would-be tag with a leading digit is no delimiter — $1tag$ reads as the positional $1 then a word", () => {
            const result = scan("select $1tag$ from t");

            expect(result.hasPositionalPlaceholder).toBe(true);
            expect(result.namedParameters).toEqual([]);
        });

        test("$ + digits sets the positional flag — single and multi-digit", () => {
            expect(scan("select $1").hasPositionalPlaceholder).toBe(true);
            expect(scan("select $12, $345").hasPositionalPlaceholder).toBe(true);
        });

        test("a statement with no $n leaves the positional flag false", () => {
            expect(scan("select :name from t").hasPositionalPlaceholder).toBe(false);
        });

        test("foo$bar is ONE word — $ continues an identifier exactly as Postgres lexes it, never opening a quote mid-word", () => {
            const result = scan("select foo$bar from t");

            expect(result.hasPositionalPlaceholder).toBe(false);
            expect(result.namedParameters).toEqual([]);
        });

        test("a$1 is one word too — digits after an in-word $ are identifier characters, not a positional placeholder", () => {
            expect(scan("select a$1 from t").hasPositionalPlaceholder).toBe(false);
        });

        test("a lone $ between spaces is plain content", () => {
            const result = scan("select 1 $ 2");

            expect(result.hasPositionalPlaceholder).toBe(false);
            expect(result.namedParameters).toEqual([]);
        });
    });

    describe("comments hide their contents", () => {
        test("a ':fake' after -- on the same line is not a candidate; the next line scans normally", () => {
            expect(scannedParameterNames("select :real -- line :fake\nfrom t where x = :also")).toEqual([
                "real",
                "also",
            ]);
        });

        test("block comments NEST — a ':fake' anywhere inside the nested run is not a candidate", () => {
            expect(scannedParameterNames("select :real /* block :fake /* nested :fake */ still */ from t"))
                .toEqual(["real"]);
        });
    });

    describe("returning-token detection — top level only", () => {
        test("a bare returning keyword is detected case-insensitively", () => {
            expect(scan("delete from t returning *").hasTopLevelReturningToken).toBe(true);
            expect(scan("delete from t ReTuRnInG *").hasTopLevelReturningToken).toBe(true);
            expect(scan("delete from t RETURNING id").hasTopLevelReturningToken).toBe(true);
        });

        test("a returning inside a CTE body is NOT the outer statement's clause — parenthesis depth hides it", () => {
            // A CTE body is always parenthesised, so its returning
            // belongs to the inner DML; reporting it as top-level made
            // the append rule skip CTE-wrapped writes, which then
            // silently produced zero rows.
            expect(
                scan("with moved as (delete from a returning *) insert into b select * from moved")
                    .hasTopLevelReturningToken
            ).toBe(false);
        });

        test("an outer returning after a CTE is top-level — depth returns to zero when the body closes", () => {
            expect(
                scan("with moved as (delete from a returning *) insert into b select * from moved returning id")
                    .hasTopLevelReturningToken
            ).toBe(true);
        });

        test("nesting is cumulative — a returning two CTE levels down is still below the surface", () => {
            expect(
                scan("with a as (with b as (delete from t returning *) select * from b) insert into x select * from a")
                    .hasTopLevelReturningToken
            ).toBe(false);
        });

        test("a stray closing parenthesis never underflows the depth — later top-level tokens stay top-level", () => {
            // Malformed SQL is the server's to reject; the scan's only
            // duty is to keep reading depth honestly after the stray.
            expect(scan("delete from t) returning *").hasTopLevelReturningToken).toBe(true);
        });

        test("an unclosed CTE body keeps its returning below the surface — depth never resets on its own", () => {
            expect(scan("with moved as (delete from a returning *").hasTopLevelReturningToken).toBe(false);
        });

        test("'returnings' is a different word — no token", () => {
            expect(scan("select returnings from t").hasTopLevelReturningToken).toBe(false);
        });

        test("'RETURNING$x' is a different word — the in-word $ makes it one identifier, not the keyword", () => {
            expect(scan("select RETURNING$x from t").hasTopLevelReturningToken).toBe(false);
        });

        test("'returning' inside a single-quoted string is content, not a token", () => {
            expect(scan("insert into t (a) values ('returning')").hasTopLevelReturningToken).toBe(false);
        });

        test("'returning' inside double-quoted identifiers is content — a table or column named returning is not a clause", () => {
            expect(scan('insert into "returning stuff" ("returning") values (1)').hasTopLevelReturningToken).toBe(false);
        });

        test("'returning' inside comments and dollar-quotes is content", () => {
            expect(scan("select 1 -- returning\nfrom t").hasTopLevelReturningToken).toBe(false);
            expect(scan("select 1 /* returning */ from t").hasTopLevelReturningToken).toBe(false);
            expect(scan("select $$ returning $$ from t").hasTopLevelReturningToken).toBe(false);
        });
    });

    describe("top-level command keyword resolution", () => {
        test("a plain statement's first word is its command — lowercased, whatever the source case", () => {
            expect(scan("select * from t").topLevelCommandKeyword).toBe("select");
            expect(scan("INSERT INTO t (a) VALUES (1)").topLevelCommandKeyword).toBe("insert");
            expect(scan("update t set a = 1").topLevelCommandKeyword).toBe("update");
            expect(scan("delete from t").topLevelCommandKeyword).toBe("delete");
            expect(
                scan("merge into t using s on t.id = s.id when matched then update set a = 1").topLevelCommandKeyword
            ).toBe("merge");
        });

        test("leading whitespace and comments do not shift the command", () => {
            expect(scan("  \n\t select 1").topLevelCommandKeyword).toBe("select");
            expect(scan("-- lead\nselect 1").topLevelCommandKeyword).toBe("select");
            expect(scan("/* lead */ select 1").topLevelCommandKeyword).toBe("select");
        });

        test("a with-chain resolves to the command AFTER the chain — the select-read-back idiom is a select", () => {
            // Regression: while the command went unresolved, the
            // …Returning append rule bolted `returning *` onto this
            // idiom's top-level select — a clause select cannot carry
            // (42601 at the server).
            expect(
                scan("with ins as (insert into t (a) values (1) returning id) select * from ins").topLevelCommandKeyword
            ).toBe("select");
        });

        test("a with-chain topped by dml resolves to that dml — the CTE body's command never wins", () => {
            expect(
                scan("with moved as (delete from a returning *) insert into b select * from moved").topLevelCommandKeyword
            ).toBe("insert");
        });

        test("multi-CTE chains step name by name to the command", () => {
            expect(
                scan("with a as (select 1), b as (select 2) update t set x = 1").topLevelCommandKeyword
            ).toBe("update");
        });

        test("recursive, column lists, and NOT MATERIALIZED are chain scaffolding — stepped over", () => {
            expect(scan("with recursive t as (select 1) select * from t").topLevelCommandKeyword).toBe("select");
            expect(scan("with x (a, b) as (select 1, 2) select * from x").topLevelCommandKeyword).toBe("select");
            expect(
                scan("with x as not materialized (select 1) delete from t using x where t.id = x.id")
                    .topLevelCommandKeyword
            ).toBe("delete");
        });

        test("SEARCH and CYCLE clauses are stepped over — their column words are never the command", () => {
            expect(
                scan(
                    "with recursive t as (select 1 union all select n + 1 from t) "
                    + "search depth first by n set ordering select * from t"
                ).topLevelCommandKeyword
            ).toBe("select");
            expect(
                scan("with recursive t as (select 1) cycle n set is_cycle using path select * from t")
                    .topLevelCommandKeyword
            ).toBe("select");
        });

        test('a double-quoted CTE name fills the name slot — a chain named "select" still resolves to its real command', () => {
            expect(scan('with "select" as (select 1) select * from "select"').topLevelCommandKeyword).toBe("select");
            expect(
                scan('with "select" as (select 1) insert into t select * from "select"').topLevelCommandKeyword
            ).toBe("insert");
        });

        test("select-natured commands beyond select resolve as themselves — values and table", () => {
            expect(scan("values (1), (2)").topLevelCommandKeyword).toBe("values");
            expect(scan("table t").topLevelCommandKeyword).toBe("table");
        });

        test("a parenthesised set operation resolves to its operator word — the parens hide the select", () => {
            // Documented: the append rule's polarity turns this into a
            // loud server-side rejection, never a silent skip.
            expect(scan("(select 1) union (select 2)").topLevelCommandKeyword).toBe("union");
        });

        test("empty and comment-only text resolve to null — there is no command", () => {
            expect(scan("").topLevelCommandKeyword).toBe(null);
            expect(scan("-- only a comment").topLevelCommandKeyword).toBe(null);
            expect(scan("   \n\t ").topLevelCommandKeyword).toBe(null);
        });
    });

    describe("statement-separator detection", () => {
        test("a semicolon followed by another statement is a separator — the text is multi-statement", () => {
            expect(scan("select 1; select 2").hasStatementSeparator).toBe(true);
            expect(scan("select 1 as probe; create table leak (x int)").hasStatementSeparator).toBe(true);
        });

        test("a trailing semicolon is NOT a separator — a content-free tail is one statement", () => {
            expect(scan("select 1;").hasStatementSeparator).toBe(false);
            expect(scan("select 1;  ").hasStatementSeparator).toBe(false);
            expect(scan("select 1; -- done").hasStatementSeparator).toBe(false);
            expect(scan("select 1; /* done */").hasStatementSeparator).toBe(false);
        });

        test("semicolons inside strings, comments and dollar-quotes are content, never separators", () => {
            expect(scan("insert into t (a) values ('a;b')").hasStatementSeparator).toBe(false);
            expect(scan("select 1 /* a; b */ from t").hasStatementSeparator).toBe(false);
            expect(scan("select $$ a; b $$ from t").hasStatementSeparator).toBe(false);
        });

        test("doubled semicolons with nothing between them are not separators — empty statements carry no content", () => {
            expect(scan("select 1;;").hasStatementSeparator).toBe(false);
        });
    });

    describe("trailing-semicolon detection", () => {
        test("a final semicolon is surfaced by index", () => {
            expect(scan("select 1;").trailingSemicolonIndex).toBe(8);
        });

        test("no semicolon at all surfaces null", () => {
            expect(scan("select 1").trailingSemicolonIndex).toBe(null);
        });

        test("whitespace after the semicolon keeps it trailing", () => {
            expect(scan("select 1;  \n\t").trailingSemicolonIndex).toBe(8);
        });

        test("a trailing line comment keeps it trailing — comments are not content", () => {
            expect(scan("select 1; -- done").trailingSemicolonIndex).toBe(8);
        });

        test("a trailing block comment keeps it trailing, even an unterminated one", () => {
            expect(scan("select 1;\n/* closing note */").trailingSemicolonIndex).toBe(8);
            expect(scan("select 1; /* never closed").trailingSemicolonIndex).toBe(8);
        });

        test("meaningful content after a semicolon clears the candidate — a mid-text semicolon is never trailing", () => {
            expect(scan("select 1; select 2").trailingSemicolonIndex).toBe(null);
        });

        test("with several statements the LAST semicolon wins when only it is trailing", () => {
            expect(scan("select 1; select 2;").trailingSemicolonIndex).toBe(18);
        });

        test("a semicolon inside a string is content the scanner never sees as structure", () => {
            expect(scan("select 'a;b'").trailingSemicolonIndex).toBe(null);
            expect(scan("select 'a;b';").trailingSemicolonIndex).toBe(12);
        });

        test("a string AFTER a semicolon clears the candidate — quoted content is still content", () => {
            expect(scan("select 1; ';'").trailingSemicolonIndex).toBe(null);
        });
    });

    describe("EOF safety — every construct tolerated as the final character", () => {
        // An unterminated run or a dangling opener must consume to the
        // end without looping or misreading — the server rejects the
        // SQL itself; the scanner's only duty is to terminate honestly.
        test("an unterminated single-quoted string consumes to the end", () => {
            expect(scan("select 'never closed :fake").namedParameters).toEqual([]);
        });

        test("an unterminated dollar-quote consumes to the end — both $$ and tagged forms", () => {
            expect(scan("select $$ never closed :fake").namedParameters).toEqual([]);
            expect(scan("select $tag$ never closed :fake").namedParameters).toEqual([]);
        });

        test("an unterminated block comment consumes to the end, nesting included", () => {
            expect(scan("select 1 /* open /* deeper */ still open :fake").namedParameters).toEqual([]);
        });

        test("a line comment without a final newline consumes to the end", () => {
            expect(scan("select 1 -- no newline :fake").namedParameters).toEqual([]);
        });

        test("a colon as the very last character is a lone colon", () => {
            const result = scan("select a:");

            expect(result.namedParameters).toEqual([]);
            expect(result.hasPositionalPlaceholder).toBe(false);
        });

        test("a dollar as the very last character is a lone dollar", () => {
            expect(scan("select a$").hasPositionalPlaceholder).toBe(false);
        });

        test("a semicolon as the very last character is trailing", () => {
            expect(scan("select a;").trailingSemicolonIndex).toBe(8);
        });

        test("an escape-string backslash as the final character cannot read past the end", () => {
            expect(scan("select E'abc\\").namedParameters).toEqual([]);
        });

        test("degenerate one and two character inputs all terminate", () => {
            expect(scan(":").namedParameters).toEqual([]);
            expect(scan("$").hasPositionalPlaceholder).toBe(false);
            expect(scan("'").namedParameters).toEqual([]);
            expect(scan("--").trailingSemicolonIndex).toBe(null);
            expect(scan("/*").trailingSemicolonIndex).toBe(null);
            expect(scan("").namedParameters).toEqual([]);
        });

        test("a returning keyword as the final word is still detected", () => {
            expect(scan("delete from t returning").hasTopLevelReturningToken).toBe(true);
        });
    });

    describe("astral characters", () => {
        test("an emoji inside a literal keeps every later span honest — the recorded span still slices to the placeholder", () => {
            // '🙂' is two UTF-16 code units; spans are code-unit
            // indices, so slicing by them must stay exact after it.
            const sqlText = "select '🙂 café' as label, :id from t";
            const result = scan(sqlText);

            expect(result.namedParameters).toHaveLength(1);

            const occurrence = result.namedParameters[0];
            expect(sqlText.slice(occurrence.startIndex, occurrence.endIndex)).toBe(":id");
        });
    });

    describe("scan() re-entry", () => {
        test("scanning the same lexer twice yields identical results — state fully resets per scan", () => {
            const lexer = new SqlLexer("select :a, :b from t; -- tail");
            const firstScan = lexer.scan();
            const secondScan = lexer.scan();

            expect(secondScan).toEqual(firstScan);
        });
    });

    describe("session-state detection — what the pool's release hygiene reads", () => {
        test.each([
            ["set search_path to app", "a session-level SET"],
            ["SET SESSION statement_timeout = '5s'", "an explicit session SET, case-insensitively"],
            ["set role reporting", "a role change"],
            ["create temp table import_rows (id int)", "a temp table"],
            ["CREATE TEMPORARY TABLE t (id int)", "the long temporary spelling"],
            ["create global temporary table t (id int)", "the GLOBAL noise word before temporary"],
            ["create local temp table t (id int)", "the LOCAL noise word before temp"],
            ["prepare fetch_plan as select 1", "a session prepared statement"],
            ["listen order_events", "a LISTEN registration"],
            ["declare c cursor with hold for select 1", "a holdable cursor"],
        ])("'%s' is flagged — %s outlives the statement", (sqlText) => {
            expect(scan(sqlText).dirtiesSessionState).toBe(true);
        });

        // Regression rows: everyday spellings that create session
        // state under a command (or word order) the original window
        // could not see — each one leaked a temp object to the next
        // borrower under "auto" before the scan learnt it.
        test.each([
            ["select * into temp scratch from users", "SELECT INTO TEMP creates a temp table mid-select"],
            ["select * into temporary scratch from users", "the long temporary spelling of SELECT INTO"],
            ["select * into temp table scratch from users", "the optional TABLE noise word after TEMP"],
            ["SELECT id INTO TEMP big_rows FROM t WHERE x > 1", "SELECT INTO TEMP, case-insensitively"],
            ["select * into pg_temp.scratch from users", "a pg_temp-qualified SELECT INTO target"],
            ["with recent as (select * from events) select * into temp scratch from recent", "SELECT INTO TEMP behind a CTE chain"],
            ["create or replace temp view active_users as select 1", "OR REPLACE before TEMP is noise, not a shield"],
            ["create or replace temporary view v as select 1", "OR REPLACE with the long temporary spelling"],
            ["create table pg_temp.scratch (id int)", "pg_temp qualification makes any created table temporary"],
            ["create view pg_temp.v as select 1", "a pg_temp-qualified view"],
            ["create recursive view pg_temp.r (n) as select 1", "the RECURSIVE noise word before a pg_temp view"],
        ])("'%s' is flagged — %s", (sqlText) => {
            expect(scan(sqlText).dirtiesSessionState).toBe(true);
        });

        // Regression rows: the state-REMOVERS are flagged too. The
        // framework applies a configured search_path as a post-connect
        // session-level SET, so RESET ALL / RESET search_path / DISCARD
        // revert it to the SERVER default — below the baseline — for
        // every later borrower; only the release reset's replay
        // restores it. DEALLOCATE / UNLISTEN ride with the family for
        // one honest rule.
        test.each([
            ["reset all", "RESET ALL reverts the post-connect search_path to the server default"],
            ["reset search_path", "RESET of the exact setting the framework establishes"],
            ["discard all", "DISCARD clears the post-connect establishment along with everything else"],
            ["deallocate fetch_plan", "a state-remover in the flagged family"],
            ["unlisten order_events", "a state-remover in the flagged family"],
        ])("'%s' is flagged — %s", (sqlText) => {
            expect(scan(sqlText).dirtiesSessionState).toBe(true);
        });

        test.each([
            ["select * from t", "a plain read"],
            ["insert into t (a) values (1)", "INSERT INTO is not SELECT INTO"],
            ["set local statement_timeout = '5s'", "SET LOCAL reverts at transaction end"],
            ["SET LOCAL lock_timeout = '1s'", "SET LOCAL, case-insensitively"],
            ["create table t (id int)", "a permanent table is catalogue state, not session state"],
            ["create unlogged table t (id int)", "unlogged is not temporary"],
            ["create or replace view v as select 1", "OR REPLACE on a permanent view"],
            ["create table temp (id int)", "a permanent table merely NAMED temp"],
            ["create table t as select * from pg_temp.old_scratch", "pg_temp read beyond the window creates a permanent table"],
            ["select * into unlogged results from users", "an unlogged SELECT INTO target is a permanent object"],
            ["select * into archive_rows from users", "a plain SELECT INTO target is a permanent object"],
            ["select id, into_count from metrics", "a column merely NAMED into_count"],
            ['create table "pg_temp".scratch (id int)', "a QUOTED pg_temp qualification is a documented blind spot: word capture reads unquoted identifiers only, and the docs list it beside function-call effects"],
            ["with ins as (insert into t values (1) returning id) select * from ins", "a CTE chain resolves to its select"],
            ["-- just a comment", "comment-only text has no command"],
        ])("'%s' is NOT flagged — %s", (sqlText) => {
            expect(scan(sqlText).dirtiesSessionState).toBe(false);
        });

        test("only the TOP-LEVEL command counts — the keywords inside strings, comments and subexpressions never trip the flag", () => {
            expect(scan("select 'set search_path to evil' as note from t").dirtiesSessionState).toBe(false);
            expect(scan("select * from t -- create temp table decoy").dirtiesSessionState).toBe(false);
            expect(scan("insert into audit (v) values ('listen ch')").dirtiesSessionState).toBe(false);
            expect(scan("select 'into temp decoy' as note from t").dirtiesSessionState).toBe(false);
        });
    });
});

describe("positional placeholder spans", () => {
    /**
     * The spans are what the debug renderer replaces from — it has no
     * scanner of its own, so a `$n` the lexer does not call a
     * placeholder is one nothing will ever rewrite.
     */

    function spansOf(text: string): readonly { readonly index: number; readonly startIndex: number; readonly endIndex: number }[]
    {
        return new SqlLexer(text).scan().positionalPlaceholders;
    }

    test("each placeholder carries its number and its exact half-open span", () => {
        expect(spansOf("select $1, $2")).toEqual([
            { index: 1, startIndex: 7, endIndex: 9 },
            { index: 2, startIndex: 11, endIndex: 13 },
        ]);
    });

    test("a span covers the whole token, so a two-digit number is three characters wide", () => {
        expect(spansOf("select $10")).toEqual([{ index: 10, startIndex: 7, endIndex: 10 }]);
    });

    test("the spans are in TEXT order, not in number order", () => {
        expect(spansOf("select $2, $1").map((span) => span.index)).toEqual([2, 1]);
    });

    test("one parameter used twice yields two spans, both naming it", () => {
        expect(spansOf("select $1, $1").map((span) => span.index)).toEqual([1, 1]);
    });

    test.each([
        ["a string literal", "select '$1', $2"],
        ["a quoted identifier", "select \"$1\", $2"],
        ["a dollar quote", "select $$ $1 $$, $2"],
        ["a tagged dollar quote", "select $tag$ $1 $tag$, $2"],
    ])("a $n inside %s is not a placeholder", (_label, text) => {
        expect(spansOf(text).map((span) => span.index)).toEqual([2]);
    });

    test("a $n after a line comment's start is not a placeholder", () => {
        expect(spansOf("select $1 -- $2").map((span) => span.index)).toEqual([1]);
    });

    test("a block comment hides what it contains and nothing after it", () => {
        expect(spansOf("select $1 /* $2 */ , $3").map((span) => span.index)).toEqual([1, 3]);
    });

    test("`$1tag$` is a PLACEHOLDER followed by text — a dollar-quote tag cannot start with a digit", () => {
        expect(spansOf("select $1tag$ x $1tag$").map((span) => span.index)).toEqual([1, 1]);
    });

    test("a $n that is part of a word is not a placeholder", () => {
        expect(spansOf("select a$1")).toEqual([]);
    });

    test.each([
        ["$0", "select $0", 0],
        ["a leading zero", "select $01", 1],
    ])("%s parses honestly rather than being rewritten", (_label, text, expectedIndex) => {
        expect(spansOf(text)[0].index).toBe(expectedIndex);
    });

    test("a span is exact in UTF-16 code units, so an astral character before it does not shift it", () => {
        const text = "select '\u{1F642}', $1";

        expect(text.slice(spansOf(text)[0].startIndex, spansOf(text)[0].endIndex)).toBe("$1");
    });

    test("hasPositionalPlaceholder agrees with the spans, in both directions", () => {
        expect(new SqlLexer("select $1").scan().hasPositionalPlaceholder).toBe(true);
        expect(new SqlLexer("select a$1").scan().hasPositionalPlaceholder).toBe(false);
        expect(new SqlLexer("select '$1'").scan().hasPositionalPlaceholder).toBe(false);
    });
});
