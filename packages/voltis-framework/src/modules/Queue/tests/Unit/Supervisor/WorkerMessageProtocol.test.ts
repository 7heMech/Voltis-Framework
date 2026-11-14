import { describe, expect, test } from "bun:test";

import { WorkerMessageProtocol } from "@voltis/modules/Queue/Supervisor/WorkerMessageProtocol";
import { WorkerStopBudget } from "@voltis/modules/Queue/Supervisor/WorkerStopBudget";

/**
 * `WorkerMessageProtocol` is the one message a worker sends its
 * supervisor, `{ type: "ready", stopBudgetMs }`, built by the worker and
 * judged by the supervisor. The message crosses a process boundary, and a
 * worker from another version of the framework may send something else,
 * so `read()` hands back a message only when every field is one a worker
 * could have built, and rebuilds it from those fields alone: the
 * supervisor waits the stop budget before it force-kills the worker, so a
 * budget that passed unjudged could hang a stop or kill a worker that was
 * stopping as asked.
 *
 * Messages arrive over a JSON channel, so the hostile shapes here are the
 * ones JSON can carry: `JSON.parse` makes a `__proto__` key an own data
 * property, and a NaN or an infinity the worker computed arrives as
 * `null`.
 */

const TIMER_CEILING_MS = 2_147_483_647;

/** A ready message with `stopBudgetMs` swapped for `budget`, as it would arrive. */
function readyWith(budget: unknown): Record<string, unknown>
{
    return { type: "ready", stopBudgetMs: budget };
}

describe("WorkerMessageProtocol.ready() builds the message a worker sends once it is taking jobs", () =>
{
    test("it carries the type and the stop budget, and nothing else", () =>
    {
        const message = WorkerMessageProtocol.ready(65_000);

        expect(message).toEqual({ type: "ready", stopBudgetMs: 65_000 });
        expect(Object.keys(message)).toEqual(["type", "stopBudgetMs"]);
    });

    test("what it builds reads back whole, so the supervisor understands every ready report a worker sends", () =>
    {
        const sentOverTheChannel: unknown = JSON.parse(JSON.stringify(WorkerMessageProtocol.ready(65_000)));

        expect(WorkerMessageProtocol.read(sentOverTheChannel)).toEqual({ type: "ready", stopBudgetMs: 65_000 });
    });
});

describe("WorkerMessageProtocol.read() hands back a ready message rebuilt field by field", () =>
{
    test("the message handed back is a new object, not the one that arrived", () =>
    {
        const arrived = readyWith(65_000);
        const message = WorkerMessageProtocol.read(arrived);

        expect(message).toEqual({ type: "ready", stopBudgetMs: 65_000 });
        expect(message).not.toBe(arrived);
    });

    test("keys beyond the two a worker sends never reach the supervisor", () =>
    {
        const message = WorkerMessageProtocol.read({ ...readyWith(65_000), pid: 1, command: "rm -rf /", nested: { a: 1 } });

        expect(message).toEqual({ type: "ready", stopBudgetMs: 65_000 });
        expect(Object.keys(message ?? {})).toEqual(["type", "stopBudgetMs"]);
    });

    test("a __proto__ key, which JSON.parse makes an own property, is dropped, and Object.prototype is left alone", () =>
    {
        const arrived: unknown = JSON.parse('{"type":"ready","stopBudgetMs":65000,"__proto__":{"polluted":true}}');
        const message = WorkerMessageProtocol.read(arrived);

        expect(message).toEqual({ type: "ready", stopBudgetMs: 65_000 });
        expect(Object.hasOwn(message ?? {}, "__proto__")).toBe(false);
        expect(Object.getPrototypeOf(message)).toBe(Object.prototype);
        expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    });

    test("a message whose only key is __proto__ is refused: the fields it holds are not the message's own", () =>
    {
        const arrived: unknown = JSON.parse('{"__proto__":{"type":"ready","stopBudgetMs":65000}}');

        expect(WorkerMessageProtocol.read(arrived)).toBeNull();
    });

    test("a constructor.prototype shape beside the fields is dropped too", () =>
    {
        const arrived: unknown = JSON.parse('{"type":"ready","stopBudgetMs":65000,"constructor":{"prototype":{"polluted":true}}}');

        expect(WorkerMessageProtocol.read(arrived)).toEqual({ type: "ready", stopBudgetMs: 65_000 });
    });

    test("the edges of the stop budget, 1 ms and the timer ceiling, are read", () =>
    {
        expect(WorkerMessageProtocol.read(readyWith(1))).toEqual({ type: "ready", stopBudgetMs: 1 });
        expect(WorkerMessageProtocol.read(readyWith(TIMER_CEILING_MS))).toEqual({
            type: "ready",
            stopBudgetMs: TIMER_CEILING_MS,
        });
        expect(WorkerStopBudget.MAXIMUM_MS).toBe(TIMER_CEILING_MS);
    });
});

describe("WorkerMessageProtocol.read() refuses anything a worker could not have sent", () =>
{
    test("a value that is not an object is refused, without throwing", () =>
    {
        for (const candidate of [null, undefined, "ready", 65_000, true, 65_000n, Symbol("ready")])
        {
            expect(WorkerMessageProtocol.read(candidate)).toBeNull();
        }
    });

    test("a function is refused, even one carrying both fields", () =>
    {
        const disguised = Object.assign(() => "ready", readyWith(65_000));

        expect(WorkerMessageProtocol.read(disguised)).toBeNull();
    });

    test("an array is refused, even one carrying both fields as properties or holding a whole ready message", () =>
    {
        const arrayWithFields = Object.assign([], readyWith(65_000));

        expect(WorkerMessageProtocol.read(arrayWithFields)).toBeNull();
        expect(WorkerMessageProtocol.read([readyWith(65_000)])).toBeNull();
    });

    test("a message with no type, or a type other than \"ready\" in any spelling, is refused", () =>
    {
        const types: readonly unknown[] = [
            undefined,
            null,
            "",
            "Ready",
            "READY",
            "ready ",
            " ready",
            "ready\x00",
            "re\u0430dy",
            "stopping",
            ["ready"],
            { type: "ready" },
        ];

        for (const type of types)
        {
            expect(WorkerMessageProtocol.read({ type: type, stopBudgetMs: 65_000 })).toBeNull();
        }
    });

    test("a ready message with no stop budget is refused", () =>
    {
        expect(WorkerMessageProtocol.read({ type: "ready" })).toBeNull();
    });

    test("a stop budget at 0, below it, or past the timer ceiling is refused", () =>
    {
        for (const budget of [0, -0, -1, -65_000, TIMER_CEILING_MS + 1])
        {
            expect(WorkerMessageProtocol.read(readyWith(budget))).toBeNull();
        }
    });

    test("a stop budget that is not a whole number of milliseconds is refused", () =>
    {
        for (const budget of [0.5, 1.5, 65_000.25])
        {
            expect(WorkerMessageProtocol.read(readyWith(budget))).toBeNull();
        }
    });

    test("NaN, the infinities and integers past 2^53 are refused, and so is the null a JSON channel turns them into", () =>
    {
        for (const budget of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53, 1e21])
        {
            expect(WorkerMessageProtocol.read(readyWith(budget))).toBeNull();
        }

        const overTheChannel: unknown = JSON.parse(JSON.stringify(readyWith(Number.NaN)));

        expect(overTheChannel).toEqual({ type: "ready", stopBudgetMs: null });
        expect(WorkerMessageProtocol.read(overTheChannel)).toBeNull();
    });

    test("a stop budget that only looks like a number is refused", () =>
    {
        for (const budget of ["65000", "1e3", 65_000n, true, [65_000], { value: 65_000 }, new Number(65_000)])
        {
            expect(WorkerMessageProtocol.read(readyWith(budget))).toBeNull();
        }
    });
});
