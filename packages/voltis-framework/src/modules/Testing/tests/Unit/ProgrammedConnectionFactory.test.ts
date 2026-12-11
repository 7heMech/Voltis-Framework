import { describe, expect, test } from "bun:test";

import { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { ProgrammedConnectionFactory } from "#voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";

describe("ProgrammedConnectionFactory", () => {
    describe("immediate mode", () => {
        test("each factory call builds a fresh configured fake, logged in creation order", async () => {
            const programmed = new ProgrammedConnectionFactory({}, (connection) =>
            {
                connection.scriptDefaultResult({ rows: [{ configured: true }], affectedCount: 1 });
            });

            const firstConnection = await programmed.factory();
            const secondConnection = await programmed.factory();

            expect(firstConnection).toBeInstanceOf(FakeDriverConnection);
            expect(secondConnection).not.toBe(firstConnection);
            expect(programmed.creationCount).toBe(2);
            expect(programmed.builtConnections).toEqual([
                firstConnection as FakeDriverConnection,
                secondConnection as FakeDriverConnection,
            ]);

            const probe = await firstConnection.execute({ text: "select anything", parameters: [] });
            expect(probe.rows[0]).toEqual({ configured: true });
        });

        test("connection options flow into every built fake", async () => {
            const programmed = new ProgrammedConnectionFactory({ encrypted: true });

            const connection = await programmed.factory();

            expect(connection.isEncrypted()).toBe(true);
        });
    });

    describe("queued failures", () => {
        test("queued failures reject consecutive creations in order, then building resumes", async () => {
            const firstFailure = new Error("first creation refused");
            const secondFailure = new Error("second creation refused");
            const programmed = new ProgrammedConnectionFactory()
                .queueCreationFailure(firstFailure)
                .queueCreationFailure(secondFailure);

            await expect(programmed.factory()).rejects.toBe(firstFailure);
            await expect(programmed.factory()).rejects.toBe(secondFailure);
            await expect(programmed.factory()).resolves.toBeInstanceOf(FakeDriverConnection);

            // Failed calls still count — the pool asked three times.
            expect(programmed.creationCount).toBe(3);
            expect(programmed.builtConnections).toHaveLength(1);
        });
    });

    describe("deferred mode", () => {
        test("creations park unsettled until the test settles them, independently and out of order", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();

            const firstCreation = programmed.factory();
            const secondCreation = programmed.factory();
            const settledMarker = await Promise.race([
                firstCreation.then(() => "settled"),
                Bun.sleep(20).then(() => "still pending"),
            ]);

            expect(settledMarker).toBe("still pending");
            expect(programmed.pendingCreations).toHaveLength(2);

            const secondConnection = programmed.pendingCreations[1].settleWithNewConnection();
            const firstConnection = programmed.pendingCreations[0].settleWithNewConnection();

            expect(await secondCreation).toBe(secondConnection);
            expect(await firstCreation).toBe(firstConnection);
        });

        test("a parked creation can be failed on command with the exact error", async () => {
            const programmed = new ProgrammedConnectionFactory().deferCreations();
            const lateFailure = new Error("failed by the test");

            const parkedCreation = programmed.factory();
            programmed.pendingCreations[0].failWith(lateFailure);

            await expect(parkedCreation).rejects.toBe(lateFailure);
        });

        test("a queued failure outranks deferral — the call rejects immediately without parking", async () => {
            const queuedFailure = new Error("refused before parking");
            const programmed = new ProgrammedConnectionFactory()
                .deferCreations()
                .queueCreationFailure(queuedFailure);

            await expect(programmed.factory()).rejects.toBe(queuedFailure);
            expect(programmed.pendingCreations).toHaveLength(0);
        });
    });
});
