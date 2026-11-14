import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { QueueSchemaSql } from "@voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueTables } from "@voltis/modules/Queue/Drivers/Database/QueueTables";

/**
 * Until migrations exist, an app creates the queue's tables with
 * `queue:install-tables`, and the queue's docs show the SQL it runs, so a
 * reader can review it or run it by hand. A drift guard: it reads the real
 * docs page and compares the block between its markers with what the
 * command would run for the default table names, so a change to either
 * fails here until both agree.
 */

const DOCS_PAGE_PATH = fileURLToPath(new URL("../../../../../docs/queue/connections-and-drivers.md", import.meta.url));

const START_MARKER = "<!-- queue-install-sql:start -->";

const END_MARKER = "<!-- queue-install-sql:end -->";

const OPENING_FENCE = "```sql\n";

const CLOSING_FENCE = "\n```";

/** The SQL inside the fenced block between the page's markers, failing loud when the markers or the fence are missing. */
function sqlShownOnThePage(): string
{
    const page = readFileSync(DOCS_PAGE_PATH, "utf-8");
    const startIndex = page.indexOf(START_MARKER);
    const endIndex = page.indexOf(END_MARKER);

    if (startIndex === -1 || endIndex === -1 || endIndex < startIndex)
    {
        throw new Error(`${DOCS_PAGE_PATH} must hold the install SQL between '${START_MARKER}' and '${END_MARKER}'.`);
    }

    const between = page.slice(startIndex + START_MARKER.length, endIndex).trim();

    if (between.startsWith(OPENING_FENCE) === false || between.endsWith(CLOSING_FENCE) === false)
    {
        throw new Error(`The block between '${START_MARKER}' and '${END_MARKER}' must be one fenced sql block.`);
    }

    return between.slice(OPENING_FENCE.length, -CLOSING_FENCE.length);
}

describe("the install SQL the queue's docs show", () =>
{
    test("is exactly what queue:install-tables runs for the default table names", () =>
    {
        expect(sqlShownOnThePage()).toBe(QueueSchemaSql.render(QueueTables.DEFAULT_NAMES));
    });

    test("names every table the queue keeps, so no table is left out of the page", () =>
    {
        const shown = sqlShownOnThePage();

        for (const tableName of Object.values(QueueTables.DEFAULT_NAMES))
        {
            expect(shown).toContain(`create table if not exists ${QueueSchemaSql.quoteIdentifier(tableName)} (`);
        }
    });
});
