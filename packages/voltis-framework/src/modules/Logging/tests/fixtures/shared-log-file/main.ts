import { SharedLogWriter } from "@voltis/modules/Logging/tests/fixtures/shared-log-file/SharedLogWriter";

// One of several processes writing to one log file through a
// RotatingFileTransport, started by SharedLogFile.test.ts. It says `ready`
// once its transport is built, waits for the go file, writes numbered
// lines, closes the transport and says how many lines it wrote. Any
// failure, a crash from a stream included, ends it with a non-zero exit
// code and the error on stderr.
//
// Its arguments, each `--name=value`:
// - `log`: the shared log file.
// - `strategy`: `size` or `daily`, with `max-bytes` and `max-files`.
// - `writer`: the id written into every line.
// - `lines`: how many lines to write, when no control file stops it first.
// - `sync-every`: every line whose number plus one is a multiple of this
//   goes through the sync path `fatal()` uses; `0` for none.
// - `padding`: how many code points of padding each line carries.
// - `go`: the file whose appearance starts the writing.
// - `control`: the control file, which the framework clock reads, and
//   whose `stop` ends the writing.
// - `per-day`: once this many lines carry one UTC day, the writer prints
//   `writer=<id> day=<YYYY-MM-DD>`.
// - `pause-after-day`: `true` to write nothing more, once that line is
//   printed, until the clock reaches another day or the control says stop.
// - `interval-ms`: how long to sleep after each line.

/** The longest a writer runs before it gives up, so no run outlives its case. */
const LONGEST_RUN_MS = 60_000;

const giveUpTimer = setTimeout(() =>
{
    console.error(`The writer gave up after ${LONGEST_RUN_MS}ms.`);
    process.exit(3);
}, LONGEST_RUN_MS);

try
{
    await new SharedLogWriter(SharedLogWriter.settingsFrom(process.argv.slice(2))).run();
    clearTimeout(giveUpTimer);
}
catch (writerFailure)
{
    console.error(writerFailure);
    process.exit(1);
}
