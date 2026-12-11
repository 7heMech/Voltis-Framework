import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";
import type { ServerStatusSnapshot } from "#voltis/modules/Server/Instance/ServerStatusFile";
import { ServerStatusFile } from "#voltis/modules/Server/Instance/ServerStatusFile";
import { MAXIMUM_SHUTDOWN_TIMEOUT_MS } from "#voltis/modules/System/Config/ShutdownConfig";

/**
 * `ServerStatusFile` is the heartbeat file at
 * `storage/framework/server.status.json`. Two properties carry the whole
 * design: writes are atomic (temp file + rename) so a reader can never
 * observe a torn snapshot, and reads treat the file as untrusted state — a
 * snapshot only comes back when every field a reader renders exists with
 * the right primitive type AND, for the numeric fields, sits inside its
 * honest domain (bounded safe integers), otherwise the read is `null`.
 *
 * The rejection cases each mutate exactly one field of a snapshot the
 * round-trip test proves valid, so the named structural check is the only
 * thing that can be rejecting the variant.
 */

let tempBasePath: string;
let statusFile: ServerStatusFile;

/** A fully valid snapshot; overrides carve out the single-field variants. */
function buildSnapshot(overrides: Partial<ServerStatusSnapshot> = {}): ServerStatusSnapshot
{
    return {
        pid: 4242,
        startedAt: "2026-08-05T10:00:00.000Z",
        heartbeatAt: "2026-08-05T10:00:30.000Z",
        hostname: "127.0.0.1",
        port: 8080,
        url: "http://127.0.0.1:8080",
        appName: "Fixture App",
        environment: "testing",
        requestsServed: 12,
        activeRequests: 3,
        resolvedShutdownTimeoutMs: 10000,
        entry: "/srv/app/main.ts",
        logFiles: ["/srv/app/storage/logs/app.log"],
        ...overrides,
    };
}

/**
 * Plant raw bytes at the status file's own path, creating the parent
 * directories the same way a real writer would — for the garbage and
 * structurally-broken cases `write()` itself can never produce.
 */
function writeRawStatusFileContents(contents: string): void
{
    mkdirSync(dirname(statusFile.path), { recursive: true });
    writeFileSync(statusFile.path, contents, "utf-8");
}

/**
 * Serialise an arbitrary record to the status path, then assert the file
 * is genuinely present before reading — so a `null` can only come from
 * structural validation, never from the missing-file branch.
 */
function readStagedRecord(record: Record<string, unknown>): ServerStatusSnapshot | null
{
    writeRawStatusFileContents(JSON.stringify(record));
    expect(existsSync(statusFile.path)).toBe(true);

    return statusFile.read();
}

beforeEach(() =>
{
    tempBasePath = mkdtempSync(joinPath(tmpdir(), "voltis-status-file-test-"));
    statusFile = new ServerStatusFile(tempBasePath);
});

afterEach(() =>
{
    rmSync(tempBasePath, { recursive: true, force: true });
});

describe("ServerStatusFile path — where the heartbeat lives", () =>
{
    test("path composes <base>/storage/framework/server.status.json from the base path it was constructed with", () =>
    {
        expect(statusFile.path).toBe(joinPath(tempBasePath, "storage", "framework", "server.status.json"));
    });
});

describe("ServerStatusFile write/read — the snapshot round trip", () =>
{
    test("write creates the storage/framework directories itself when the base path is bare", () =>
    {
        expect(existsSync(joinPath(tempBasePath, "storage"))).toBe(false);

        statusFile.write(buildSnapshot());

        expect(existsSync(statusFile.path)).toBe(true);
    });

    test("a written snapshot reads back deep-equal — every field survives the JSON round trip", () =>
    {
        const snapshot = buildSnapshot();

        statusFile.write(snapshot);

        expect(statusFile.read()).toEqual(snapshot);
    });

    test("a second write replaces the snapshot — read returns the latest heartbeat", () =>
    {
        statusFile.write(buildSnapshot());

        const refreshedSnapshot = buildSnapshot({
            heartbeatAt: "2026-08-05T10:01:00.000Z",
            requestsServed: 99,
            activeRequests: 0,
        });
        statusFile.write(refreshedSnapshot);

        expect(statusFile.read()).toEqual(refreshedSnapshot);
    });
});

describe("ServerStatusFile.write — atomicity mechanics", () =>
{
    test("write leaves no .tmp sibling behind — the temp file is renamed into place, not abandoned", () =>
    {
        statusFile.write(buildSnapshot());

        expect(existsSync(`${statusFile.path}.tmp`)).toBe(false);
        expect(existsSync(statusFile.path)).toBe(true);
    });

    test("a stale .tmp left by an interrupted writer is overwritten and consumed by the next write", () =>
    {
        mkdirSync(dirname(statusFile.path), { recursive: true });
        writeFileSync(`${statusFile.path}.tmp`, "{ torn half-written garbage", "utf-8");

        const snapshot = buildSnapshot();
        statusFile.write(snapshot);

        expect(existsSync(`${statusFile.path}.tmp`)).toBe(false);
        expect(statusFile.read()).toEqual(snapshot);
    });
});

describe("ServerStatusFile.read — inputs that fail structural validation each read as null", () =>
{
    test("a missing file reads as null — absence is a normal no-instance answer, not an error", () =>
    {
        expect(existsSync(statusFile.path)).toBe(false);
        expect(statusFile.read()).toBeNull();
    });

    test("non-JSON garbage reads as null — the parse-failure branch absorbs a torn or hand-mangled file", () =>
    {
        writeRawStatusFileContents("{ this is not JSON");
        expect(existsSync(statusFile.path)).toBe(true);

        expect(statusFile.read()).toBeNull();
    });

    test("a JSON array reads as null — a snapshot must be a plain object, even when the array wraps a valid one", () =>
    {
        writeRawStatusFileContents(JSON.stringify([buildSnapshot()]));

        expect(statusFile.read()).toBeNull();
    });

    test("JSON null reads as null via the shape check — typeof null is \"object\", so the explicit null guard is what rejects it", () =>
    {
        writeRawStatusFileContents("null");

        expect(statusFile.read()).toBeNull();
    });

    test("a snapshot with pid missing reads as null", () =>
    {
        const { pid, ...snapshotWithoutPid } = buildSnapshot();

        expect(readStagedRecord(snapshotWithoutPid)).toBeNull();
    });

    test("a snapshot with pid as a string reads as null — \"4242\" is not a number, however plausible its digits", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), pid: "4242" })).toBeNull();
    });

    test("a snapshot with pid 0 reads as null — the positive-pid bound rejects it, not the number type check", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), pid: 0 })).toBeNull();
    });

    test("a snapshot with pid -1 reads as null — a negative pid is a kill(2) process-group selector, never an instance", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), pid: -1 })).toBeNull();
    });

    test("a snapshot with pid 1e21 reads as null — beyond safe-integer range only the safe-integer bound can be what rejects it", () =>
    {
        // 1e21 is a number, positive, and finite — it fails nothing except
        // Number.isSafeInteger, so this pins that bound specifically.
        expect(readStagedRecord({ ...buildSnapshot(), pid: 1e21 })).toBeNull();
    });

    test("a snapshot with logFiles as a string reads as null — the field must be an array even when the string is a real path", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), logFiles: "/srv/app/storage/logs/app.log" })).toBeNull();
    });

    test("a snapshot with one non-string entry inside logFiles reads as null — the per-entry check walks the whole array", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), logFiles: ["/srv/app/storage/logs/app.log", 42] })).toBeNull();
    });

    test("a snapshot with a required string field as a number reads as null — hostname 8080 fails the string check", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), hostname: 8080 })).toBeNull();
    });

    test("a snapshot with a required number field as a string reads as null — port \"8080\" fails the number check", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), port: "8080" })).toBeNull();
    });

    test("a snapshot whose port overflows to Infinity (JSON 1e999) reads as null — non-finite numbers fail the safe-integer domain gate", () =>
    {
        // JSON.stringify cannot emit Infinity, but JSON.parse("1e999")
        // produces it — the one route by which a non-finite number reaches
        // the validator from a file. Number.isSafeInteger(Infinity) is
        // false, so the shared integer-domain gate is what rejects it.
        const bodyWithOverflowingPort = JSON.stringify({ ...buildSnapshot(), port: "PORT_PLACEHOLDER" })
            .replace("\"PORT_PLACEHOLDER\"", "1e999");
        writeRawStatusFileContents(bodyWithOverflowingPort);

        expect(statusFile.read()).toBeNull();
    });
});

describe("ServerStatusFile.read — numeric fields are bounded to their honest domains, not just typed", () =>
{
    // Readers ACT on these numbers — server:stop derives its wait budget
    // from resolvedShutdownTimeoutMs and corroborates SIGKILL against the
    // snapshot — so a value that is a "number" but outside its domain
    // must reject the whole snapshot. Each case mutates one field of a
    // proven-valid snapshot, so the domain bound is the only thing that
    // can be rejecting it.

    test("port 0 reads as null — the snapshot records the BOUND port, and no listener is ever bound to 0", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), port: 0 })).toBeNull();
    });

    test("port -1 reads as null — negative ports are not addressable", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), port: -1 })).toBeNull();
    });

    test("port 65536 reads as null — one above the 16-bit TCP maximum", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), port: 65_536 })).toBeNull();
    });

    test("port 8080.5 reads as null — a fractional port fails the integer gate, not the range", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), port: 8080.5 })).toBeNull();
    });

    test("ports 1 and 65535 both read back — the inclusive edges of the bindable range are legal", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), port: 1 })?.port).toBe(1);
        expect(readStagedRecord({ ...buildSnapshot(), port: 65_535 })?.port).toBe(65_535);
    });

    test("requestsServed -1 reads as null — a count can never be negative", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), requestsServed: -1 })).toBeNull();
    });

    test("requestsServed 3.7 reads as null — counts are whole", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), requestsServed: 3.7 })).toBeNull();
    });

    test("activeRequests 1e21 reads as null — beyond safe-integer precision, only the safe-integer bound can be what rejects it", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), activeRequests: 1e21 })).toBeNull();
    });

    test("counters of 0 read back, and a hand-written JSON -0 is accepted as value-equal to zero", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), requestsServed: 0, activeRequests: 0 })?.requestsServed).toBe(0);

        // JSON.parse("-0") produces negative zero (the write path never
        // does — JSON.stringify(-0) emits "0" — so only a hand-edit can).
        // -0 >= 0 holds, so the gate accepts it deliberately: every
        // consumer treats it as plain zero, e.g. it renders as "0".
        const bodyWithNegativeZero = JSON.stringify({ ...buildSnapshot(), activeRequests: "NEGATIVE_ZERO_PLACEHOLDER" })
            .replace("\"NEGATIVE_ZERO_PLACEHOLDER\"", "-0");
        writeRawStatusFileContents(bodyWithNegativeZero);
        const snapshotWithNegativeZero = statusFile.read();

        expect(snapshotWithNegativeZero).not.toBeNull();
        expect(snapshotWithNegativeZero!.activeRequests === 0).toBe(true);
        expect(String(snapshotWithNegativeZero!.activeRequests)).toBe("0");
    });

    test("resolvedShutdownTimeoutMs -60000 reads as null — a negative budget would make server:stop give up instantly and escalate on a cleanly-draining server", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), resolvedShutdownTimeoutMs: -60_000 })).toBeNull();
    });

    test("resolvedShutdownTimeoutMs 1e21 reads as null — a beyond-safe-integer budget would make server:stop wait practically forever", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), resolvedShutdownTimeoutMs: 1e21 })).toBeNull();
    });

    test("resolvedShutdownTimeoutMs 0 reads as null — the writer's own floor is 1, so 0 can only be corruption", () =>
    {
        expect(readStagedRecord({ ...buildSnapshot(), resolvedShutdownTimeoutMs: 0 })).toBeNull();
    });

    test("resolvedShutdownTimeoutMs accepts exactly the writer's domain — 1 and MAXIMUM_SHUTDOWN_TIMEOUT_MS pass, one above reads as null", () =>
    {
        expect(
            readStagedRecord({ ...buildSnapshot(), resolvedShutdownTimeoutMs: 1 })?.resolvedShutdownTimeoutMs
        ).toBe(1);
        expect(
            readStagedRecord({ ...buildSnapshot(), resolvedShutdownTimeoutMs: MAXIMUM_SHUTDOWN_TIMEOUT_MS })
                ?.resolvedShutdownTimeoutMs
        ).toBe(MAXIMUM_SHUTDOWN_TIMEOUT_MS);
        expect(
            readStagedRecord({ ...buildSnapshot(), resolvedShutdownTimeoutMs: MAXIMUM_SHUTDOWN_TIMEOUT_MS + 1 })
        ).toBeNull();
    });

    test("keys outside the snapshot contract are dropped — the returned object is rebuilt field-by-field, never the parsed record itself", () =>
    {
        const snapshot = readStagedRecord({ ...buildSnapshot(), injectedKey: "not part of the contract" });

        expect(snapshot).not.toBeNull();
        expect(Object.keys(snapshot as object).includes("injectedKey")).toBe(false);
    });
});

describe("ServerStatusFile.read — the file's bytes are decoded as UTF-8, fatally", () =>
{
    // Regression: the bytes were decoded leniently, so a byte that is not
    // UTF-8 became a replacement character and the snapshot read as valid.
    test("regression: a byte that is not UTF-8 inside a text field reads as null, rather than as text with a replacement character", () =>
    {
        const contents = Buffer.from(JSON.stringify(buildSnapshot({ appName: "Fixture PLACEHOLDER" })), "utf8");

        contents[contents.indexOf("PLACEHOLDER")] = 0xFF;
        mkdirSync(dirname(statusFile.path), { recursive: true });
        writeFileSync(statusFile.path, contents);

        expect(statusFile.read()).toBeNull();
    });

    test("multi-byte characters written as UTF-8 read back as written, and a leading byte order mark is dropped", () =>
    {
        const snapshot = buildSnapshot({ appName: "Caf\u00e9 \u{1F680}" });

        mkdirSync(dirname(statusFile.path), { recursive: true });
        writeFileSync(statusFile.path, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify(snapshot), "utf8")]));

        expect(statusFile.read()?.appName).toBe("Caf\u00e9 \u{1F680}");
    });
});

describe("ServerStatusFile.read — failures other than absence fail loud", () =>
{
    test("an unreadable status file rethrows the filesystem error instead of null-ing — a directory squatting on the path surfaces as EISDIR", () =>
    {
        mkdirSync(statusFile.path, { recursive: true });

        let caughtError: unknown = null;

        try
        {
            statusFile.read();
        }
        catch (readError)
        {
            caughtError = readError;
        }

        // The errno pins the rethrow branch: only a non-ENOENT read failure
        // escapes, and it escapes unwrapped.
        expect((caughtError as NodeJS.ErrnoException | null)?.code).toBe("EISDIR");
    });
});

describe("ServerStatusFile.remove — idempotent heartbeat removal", () =>
{
    test("removing an absent file is a no-op — no throw, still absent", () =>
    {
        expect(existsSync(statusFile.path)).toBe(false);
        expect(() => statusFile.remove()).not.toThrow();
        expect(existsSync(statusFile.path)).toBe(false);
    });

    test("removing a written snapshot deletes it, and a subsequent read reports no instance", () =>
    {
        statusFile.write(buildSnapshot());
        expect(existsSync(statusFile.path)).toBe(true);

        statusFile.remove();

        expect(existsSync(statusFile.path)).toBe(false);
        expect(statusFile.read()).toBeNull();
    });

    test("removing twice in a row is stable — the second removal finds nothing and stays silent", () =>
    {
        statusFile.write(buildSnapshot());

        statusFile.remove();

        expect(() => statusFile.remove()).not.toThrow();
        expect(existsSync(statusFile.path)).toBe(false);
    });
});

describe("ServerStatusFile.read — the file is untrusted input, so parsing must not pollute prototypes", () =>
{
    test("a JSON body carrying __proto__ keys parses without touching Object.prototype, and the snapshot still reads", () =>
    {
        // Splice the __proto__ key into otherwise-valid snapshot JSON.
        // JSON.parse creates it as an own data property (CreateDataProperty
        // semantics), so Object.prototype must come through untouched and
        // the extra key must not disturb structural validation.
        const snapshot = buildSnapshot();
        const pollutedBody = JSON.stringify(snapshot).replace(
            /^\{/,
            "{\"__proto__\":{\"polluted\":true},"
        );
        writeRawStatusFileContents(pollutedBody);

        const readSnapshot = statusFile.read();

        expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
        expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);

        expect(readSnapshot).not.toBeNull();
        expect(readSnapshot?.pid).toBe(snapshot.pid);
        expect(readSnapshot?.url).toBe(snapshot.url);
    });
});
