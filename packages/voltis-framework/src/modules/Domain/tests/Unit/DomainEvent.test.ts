import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { Clock, Instant } from "#voltis/modules/DateTime/main";
import { DomainEvent } from "#voltis/modules/Domain/main";

/**
 * A domain event is stamped, as it is created, with the framework
 * clock's now: the testable clock, so a frozen clock decides it, and the
 * system clock before anything binds one — with only `voltis/domain`
 * loaded, as in a domain unit test, which only a process of its own can
 * show, since this file's own imports load the DateTime module.
 */

const DOMAIN_ENTRY_POINT = fileURLToPath(new URL("../../main.ts", import.meta.url));

const temporaryDirectories: string[] = [];

class InvoiceIssued extends DomainEvent
{
}

afterEach(async () => {
    Clock.restore();

    for (const directory of temporaryDirectories.splice(0))
    {
        await rm(directory, { recursive: true, force: true });
    }
});

/** Runs a script of its own that loads only the Domain module, and hands back what it printed and how it exited. */
async function runWithOnlyTheDomainModule(): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>
{
    const directory = await mkdtemp(joinPath(tmpdir(), "voltis-domain-event-"));

    temporaryDirectories.push(directory);

    const scriptPath = joinPath(directory, "domain-only.ts");

    await writeFile(scriptPath, [
        `const { DomainEvent } = await import(${JSON.stringify(DOMAIN_ENTRY_POINT)});`,
        "class InvoiceIssued extends DomainEvent {}",
        "console.log(new InvoiceIssued().occurredAt.toEpochMilliseconds());",
    ].join("\n"), "utf-8");

    const child = Bun.spawn({ cmd: [process.execPath, scriptPath], stdout: "pipe", stderr: "pipe" });
    const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);

    return { exitCode, stdout: stdout.trim(), stderr };
}

describe("DomainEvent.occurredAt", () => {
    test("is the clock's now when the event is created", () => {
        const issuedAt = Instant.fromIso("2026-10-21T09:30:00.250Z");

        Clock.freeze(issuedAt);

        expect(new InvoiceIssued().occurredAt.equals(issuedAt)).toBe(true);
    });

    test("keeps the instant it was created at as the clock moves on", () => {
        const issuedAt = Instant.fromIso("2026-10-21T09:30:00.250Z");

        Clock.freeze(issuedAt);

        const event = new InvoiceIssued();

        Clock.freeze(Instant.fromIso("2026-10-22T09:30:00.250Z"));

        expect(event.occurredAt.equals(issuedAt)).toBe(true);
        expect(new InvoiceIssued().occurredAt.equals(issuedAt)).toBe(false);
    });
});

describe("DomainEvent with only the Domain module loaded", () => {
    test("is stamped with the system clock's now, so a domain unit test needs no app and no clock of its own", async () => {
        const startedAt = Date.now();
        const outcome = await runWithOnlyTheDomainModule();
        const endedAt = Date.now();

        expect(outcome.stderr).not.toContain("Clock has not been bound");
        expect(outcome.exitCode).toBe(0);

        const stampedAt = Number(outcome.stdout);

        expect(stampedAt).toBeGreaterThanOrEqual(startedAt);
        expect(stampedAt).toBeLessThanOrEqual(endedAt);
    }, 10_000);
});
