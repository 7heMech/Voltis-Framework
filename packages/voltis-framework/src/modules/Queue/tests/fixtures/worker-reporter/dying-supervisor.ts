import { WorkerSpawner } from "@voltis/modules/Queue/Supervisor/WorkerSpawner";
import { ReporterProbeFiles } from "@voltis/modules/Queue/tests/fixtures/worker-reporter/ReporterProbeFiles";

// A stand-in for a queue supervisor that is about to be killed. It starts
// one script, given with its scenario and result directory as this file's
// arguments, as the supervisor starts a worker: through the real
// WorkerSpawner, so the script gets the same IPC channel and serialisation
// a worker gets. It records the script's pid for the test's teardown, then
// waits for the test to SIGKILL it, which closes the script's channel.

const [childScriptPath = "", scenario = "", resultDirectory = ""] = process.argv.slice(2);

setTimeout(() => process.exit(ReporterProbeFiles.GAVE_UP_WAITING_EXIT_CODE), ReporterProbeFiles.LONGEST_WAIT_MS);

const child = new WorkerSpawner().spawn({
    argumentVector: [process.execPath, childScriptPath, scenario, resultDirectory],
    workingDirectory: resultDirectory,
    onMessage: (message) =>
    {
        console.error(`The dying supervisor heard a message it did not expect: ${JSON.stringify(message)}`);
    },
    onExit: (exit) =>
    {
        console.error(`The dying supervisor's child exited while the supervisor was still running: ${JSON.stringify(exit)}`);
    },
});

await Bun.write(ReporterProbeFiles.childPidPath(resultDirectory), `${child.pid}\n`);
