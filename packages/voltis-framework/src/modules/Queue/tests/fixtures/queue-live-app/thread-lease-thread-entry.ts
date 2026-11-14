import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";

// The entry of a lease thread a live case starts itself, with
// `new Worker(<this file>, { workerData })` and a `LeaseThreadStart` as the
// workerData. It hands over to `LeaseThread.serve()` as an app's entry does
// on a lease thread, and passes the thread's exit code to process.exit(),
// which on a worker thread ends only the thread.
process.exit(await LeaseThread.serve());
