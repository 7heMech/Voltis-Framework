import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScriptedProcessSignaller } from "#voltis/modules/Testing/Internal/Process/ScriptedProcessSignaller";

/**
 * The signaller the server's and the queue's stop and start engines run
 * against in their unit suites. Those suites read back which signals went
 * to which pid, and lean on each scripted process dying exactly when its
 * script says, so a signaller that answered for an unscripted pid, or let
 * a process die early, would hide the very mistakes they look for.
 */
describe("ScriptedProcessSignaller", () =>
{
    test("a pid nothing scripted is not alive, and a signal to it is reported undelivered", () =>
    {
        const signaller = new ScriptedProcessSignaller();

        expect(signaller.isAlive(10)).toBe(false);
        expect(signaller.terminate(10)).toBe(false);
        expect(signaller.kill(10)).toBe(false);
        expect([signaller.alivenessCheckedPids, signaller.terminatedPids, signaller.killedPids]).toEqual([[10], [10], [10]]);
    });

    test("each liveness dies on the signal its script names, and on no other", () =>
    {
        const signaller = new ScriptedProcessSignaller()
            .script(1, { liveness: "dies-on-terminate" })
            .script(2, { liveness: "dies-on-kill" })
            .script(3, { liveness: "always-alive" })
            .script(4, { liveness: "dead-from-the-start" });

        expect([1, 2, 3, 4].map((pid) => signaller.isAlive(pid))).toEqual([true, true, true, false]);
        expect([1, 2, 3, 4].map((pid) => signaller.terminate(pid))).toEqual([true, true, true, false]);
        expect([1, 2, 3].map((pid) => signaller.isAlive(pid))).toEqual([false, true, true]);
        expect([2, 3].map((pid) => signaller.kill(pid))).toEqual([true, true]);
        expect([2, 3].map((pid) => signaller.isAlive(pid))).toEqual([false, true]);
    });

    test("a SIGKILL ends a process scripted to die on SIGTERM that has not been sent one yet", () =>
    {
        const signaller = new ScriptedProcessSignaller().script(1, { liveness: "dies-on-terminate" });

        expect(signaller.kill(1)).toBe(true);
        expect(signaller.isAlive(1)).toBe(false);
    });

    test("already-gone makes terminate() report the ESRCH shape, leaving the process as it was", () =>
    {
        const signaller = new ScriptedProcessSignaller().script(1, { liveness: "dies-on-terminate", terminateResult: "already-gone" });

        expect(signaller.terminate(1)).toBe(false);
        expect(signaller.isAlive(1)).toBe(true);
    });

    test("a scripted failure is thrown by the signal it names, and recorded first", () =>
    {
        const refusal = new Error("EPERM: operation not permitted");
        const signaller = new ScriptedProcessSignaller()
            .script(1, { liveness: "always-alive", terminateThrows: refusal })
            .script(2, { liveness: "always-alive", killThrows: refusal });

        expect(FailureCapture.thrown(() => signaller.terminate(1), Error)).toBe(refusal);
        expect(FailureCapture.thrown(() => signaller.kill(2), Error)).toBe(refusal);
        expect([signaller.terminatedPids, signaller.killedPids]).toEqual([[1], [2]]);
        expect(signaller.kill(1)).toBe(true);
    });

    test("markDead() ends a life whatever the script says, and script() starts one afresh", () =>
    {
        const signaller = new ScriptedProcessSignaller().script(1, { liveness: "always-alive" });

        signaller.markDead(1);

        expect(signaller.isAlive(1)).toBe(false);

        signaller.script(1, { liveness: "always-alive" });

        expect(signaller.isAlive(1)).toBe(true);
    });
});
