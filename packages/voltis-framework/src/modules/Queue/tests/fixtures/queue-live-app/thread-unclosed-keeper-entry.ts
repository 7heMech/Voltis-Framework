import { Duration } from "@voltis/modules/DateTime/Duration";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { LeaseKeeper } from "@voltis/modules/Queue/Worker/LeaseKeeper";
import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";
import { QueueWorker } from "@voltis/modules/Queue/Worker/QueueWorker";
import { Application } from "@voltis/modules/System/Application";

// Composed in as `main.ts`. On its lease thread it hands over, as an app's
// entry does. On the main thread it boots the app, starts a lease keeper's
// thread from this same file, as a worker does, shuts the app down, and then
// ends with no process.exit() and without closing the keeper, so the thread
// is still running, connected to the database, when the main thread has
// nothing left to do. The process ends only if the thread does not hold it
// open.
if (LeaseThread.isCurrentThread())
{
    process.exit(await LeaseThread.serve());
}

const LEASE: Duration = Duration.ofSeconds(3);

const application = new Application({ basePath: import.meta.dir });

await application.boot();

const queues = await application.container.resolve(QueueManager);
const driver = await queues.workableDriverFor("database");
const keeper = new LeaseKeeper({
    connectionName: "database",
    plan: driver.leaseRenewalPlan(QueueWorker.newWorkerId()),
    leaseMs: LEASE.toMilliseconds(),
    blockedThreadGraceMs: QueueSettings.DEFAULT_BLOCKED_THREAD_GRACE_MS,
    renewOnMainThread: async (lease) => await driver.renewLease(lease, LEASE),
    startThread: LeaseKeeper.startThreadFromEntry,
    events: {
        onLeaseLost: (jobId) =>
        {
            process.stdout.write(`The lease thread reported job ${jobId} lost.\n`);
        },
        onRenewalFailed: (failure) =>
        {
            process.stdout.write(`The lease thread could not renew job ${failure.jobId}: ${failure.reason}\n`);
        },
        onThreadLost: (reason) =>
        {
            process.stdout.write(`The lease thread died: ${reason}\n`);
        },
        onThreadClosed: (closeFailure) =>
        {
            process.stdout.write(`The lease thread closed, with close failure ${String(closeFailure)}.\n`);
        },
    },
});

await keeper.start();
await application.shutdown();
process.stdout.write("The lease thread is ready, and this entry ends without closing it.\n");
