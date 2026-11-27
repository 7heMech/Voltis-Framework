# Scheduling

Some jobs should run on a timetable rather than in answer to a request: a digest every morning, a sync every few minutes, a report on the first of the month. A module declares them in its `schedule()` hook, once, at boot. The queue's workers then queue each run as it comes due, and one run becomes exactly one job, however many workers are running.

A scheduled run is an ordinary job once it is queued: it waits on its queue, a worker runs it, and it retries and fails as any job does ([Failures and retries](./failures-and-retries.md)).

---

## At a glance

- **A module declares its schedule in its `schedule()` hook,** with `schedule.job(Job, payload, options)` and a frequency, such as `.dailyAt('07:30')`.
- **The schedule is fixed at boot.** Every entry is checked then, and a mistake fails the boot, not a run months later.
- **An entry is read in the time zone it names,** or in `app.timezone`. A time of day the clocks skip still runs that day, and one they repeat runs once.
- **Every worker of the entry's queue connection runs the schedule,** and only one of them queues each run.
- **Nothing runs while no worker is running.** A run missed meanwhile is queued once when a worker next starts, the most recent one only.
- **A new entry never runs for the past.**
- **The `sync` driver does not run schedules:** an entry needs a `database` connection and a worker for it.

---

## Declaring a schedule

A module's `schedule()` hook receives a `Schedule`, a type from `voltis/queue`:

```typescript
// Illustrative — in a ReportsModule
public override schedule(schedule: Schedule): void
{
    schedule.job(SendDailyDigestJob).dailyAt('07:30').timezone('Europe/London');

    schedule.job(RefreshExchangeRatesJob, { source: 'ecb' }, { queue: 'rates' }).everyFifteenMinutes();

    schedule.job(SendWeeklyReportJob).weeklyOn([Weekday.Monday, Weekday.Thursday], '08:00').timezone('Europe/London');
}
```

- **`schedule.job()` takes what a `queue()` call takes:** the job class, its payload (required unless the job takes none), then its options ([Queueing — Options](./queueing.md#options)). The same job with another payload is another entry.
- **Each entry is then given one frequency,** and optionally one time zone.
- **The hook runs once,** after every module's `events()` and before any `boot()` ([Modules](../core-concepts/modules.md#the-schedule-hook)), and must not be `async`: registration closes once every module's hook has returned, so the schedule never changes while the application runs.

A scheduled job is written like any other ([Jobs](./jobs.md)). Its payload is fixed when the entry is declared, so a job that needs the current state reads it when it runs.

---

## Frequencies

| Method | Runs |
|---|---|
| `everyMinute()` | Every minute |
| `everyFiveMinutes()` | Every five minutes, on the hour and at 5, 10, 15 minutes past, and so on |
| `everyTenMinutes()` | Every ten minutes, on the hour and at 10, 20 minutes past, and so on |
| `everyFifteenMinutes()` | On the hour, and at 15, 30 and 45 minutes past |
| `everyThirtyMinutes()` | On the hour, and at half past |
| `hourly()` | Every hour, on the hour |
| `hourlyAt(minute)` | Every hour, at `minute` past it: a whole number from 0 to 59 |
| `daily()` | Every day, at midnight |
| `dailyAt(time)` | Every day, at `time` |
| `weekdays()` | Monday to Friday, at midnight |
| `weekdaysAt(time)` | Monday to Friday, at `time` |
| `weeklyOn(weekdays, time)` | Each week, on each weekday given, at `time` |
| `monthlyOn(days, time)` | Each month, on each day of the month given, at `time` |
| `yearlyOn(months, day, time)` | Each year, on `day` of each month given, at `time` |
| `cron(expression)` | Whenever the cron expression comes due ([Cron expressions](#cron-expressions)) |

- **A time is `'HH:MM'` on the 24-hour clock,** from `'00:00'` to `'23:59'`.
- **`weeklyOn()` takes a `Weekday` from `voltis/datetime`,** such as `Weekday.Monday`, or a list of them.
- **`monthlyOn()` takes a day of the month from 1 to 31, or a list of them.** A month without a given day has no run on it: the 31st runs in seven months of the year.
- **`yearlyOn()` takes a month from 1 (January) to 12 (December), or a list of them,** then the day, which must be one every month given has. The 29th of February runs in leap years only.
- **A list is given in any order,** and must neither be empty nor give a value twice.

---

## Cron expressions

`cron()` takes an expression of five fields: minute, hour, day of the month, month and weekday.

```typescript
// Illustrative — in a module's schedule() hook
schedule.job(SyncCalendarJob, { provider: 'google' }).cron('0 */6 * * 1-5').timezone('Europe/London');
```

| Field | Values |
|---|---|
| Minute | 0 to 59 |
| Hour | 0 to 23 |
| Day of the month | 1 to 31 |
| Month | 1 to 12, or a name such as `JAN` |
| Weekday | 0 to 7, where both 0 and 7 are Sunday, or a name such as `MON` |

- **Each field takes** `*` for every value, a single value, a list (`1,15`), a range (`1-5`, `MON-FRI`), or a step (`*/15`, or `9/3` for every third hour from 09:00).
- **Names of months and weekdays are read in any case.**
- **The nicknames** `@yearly` and `@annually`, `@monthly`, `@weekly`, `@daily` and `@midnight`, and `@hourly` stand for their five fields.
- **The finest an expression can ask for is every minute:** there is no field for seconds.
- **When both day fields are given,** anything but `*` in each, a day matching either runs: `0 9 15 * FRI` runs at 09:00 on the 15th and on every Friday.
- **An expression that never comes due is refused,** such as `0 0 30 2 *`, the 30th of February.

---

## Time zones

An entry is read in the zone `.timezone()` names, or, without one, in the application's `app.timezone`, which a new app reads from `APP_TIMEZONE`, defaulting to `UTC`. The time zone of the machine a worker runs on never matters.

**Name the zone on any entry whose time of day matters.** `.dailyAt('07:30').timezone('Europe/London')` runs at 07:30 in London all year, and changing the app's default zone does not move it. A zone is an IANA name, such as `'Europe/London'` or `'UTC'`, written exactly as the time zone database writes it.

**On the days the clocks change, an entry set for a time of day still runs once:**

| On the day the clocks change | An entry runs |
|---|---|
| Forward, at a time they skip, such as 01:30 in London | Once, later by the length of the gap: at 02:30, summer time |
| Back, at a time they repeat, such as 01:30 in London | Once, the first time 01:30 comes |
| Either way, every few minutes | On through the change, at each of its times as they come, the repeated hour included |

The other ways the DateTime module handles a skipped or repeated time are on [Timezones and DST](../datetime/timezones.md); for a scheduled job, the scheduler decides as above.

---

## How runs are queued

- **Every worker of the entry's queue connection runs the schedule,** from the moment it is taking jobs until it is told to stop, whatever queues it was started for. An entry's connection is the one its job goes on: the entry's `connection` option, then its job class's, then the default connection.
- **Only one of them queues each run.** As a run comes due, each worker claims it in the schedules table, and the claim and the job's insert are one statement: the first worker to claim the run queues its job, and every other worker's claim queues nothing.
- **The job then goes on its queue,** where any worker serving that queue runs it. A worker started with `--queue=mail` still queues the runs of an entry whose job goes on another queue; a worker serving that queue runs them.
- **A worker that was blocked or asleep queues one run when it catches up,** the most recent one due by then, never each run it missed.
- **The `sync` driver does not run schedules.** No worker serves a `sync` connection, so its entries never run. At boot the app logs on the `Queue` channel `` Scheduled jobs are declared on a queue connection no worker serves, so they will not run. A schedule needs a database queue connection, and a worker running `queue:work` for it. ``, and `queue:stats` warns of it too.

A new app's default connection is `sync`, so its schedule runs only once `QUEUE_CONNECTION` names a `database` connection, or each entry names one:

```typescript
// Illustrative — in a module's schedule() hook
schedule.job(SendDailyDigestJob, null, { connection: 'database' }).dailyAt('07:30');
```

**Keep the clocks of the machines running workers right.** A run is claimed by the time it was due, so a worker whose clock is ahead can claim runs early. A record of a run due more than five minutes after a worker's clock is taken as wrong, replaced, and logged as a warning.

---

## Missed runs

Nothing runs while no worker is running for the connection. When a worker next starts, it queues each entry's most recent run, if no worker queued it: one run, never a backlog. The worker logs `A scheduled job's most recent run came due while no worker had queued it, so it is queued now.`

So a scheduled job can run late. A 07:30 digest whose workers were down until 11:00 is queued at 11:00. A job whose work only makes sense near its time checks the time itself when it runs.

**A new entry never runs for the past.** The first worker to see an entry records its most recent run as queued without queueing it, so an entry deployed at 10:00 with `.dailyAt('07:30')` first runs the next morning.

**A changed entry is a new entry.** An entry is known by its job class (where it is declared, and its name), its payload, its connection, the times its expression comes due and its time zone. Changing any of these starts it afresh, so it queues nothing for the runs before the change. Writing its expression another way that comes due at the same times, `0 9 * * MON` for `0 9 * * 1`, keeps it, as does changing its other options.

**A worker runs the schedule of the code it booted with.** Workers started before an entry was deployed do not run it, so restart them after a deploy with `bun voltis queue:restart` ([The supervisor](./supervisor.md#queuerestart)) or your process manager.

---

## What is checked at boot

Each entry is checked as it is declared, and once more when registration closes. A refused entry fails the boot with `ScheduleDefinitionError` from `voltis/queue`, whose message names the module that declared it and the job, and whose `reason` says what is wrong:

| `reason` | The entry |
|---|---|
| `unqueueable-job` | Was refused by the queue, as a `queue()` call would be: its job class cannot be found again by a worker, an option is outside its domain or names an unknown connection, or its payload cannot be carried |
| `no-frequency` | Was given no frequency, so it would never run |
| `second-frequency` | Was given a frequency twice |
| `invalid-time` | Has a time of day, minute, weekday, day of the month or month outside its range, or a list that is empty or gives a value twice |
| `invalid-expression` | Has a cron expression that cannot be read |
| `invalid-timezone` | Names a zone that is not a known IANA zone, or names none where the app has no `app.timezone` |
| `second-timezone` | Was given a time zone twice |
| `no-future-run` | Has an expression that never comes due |
| `duplicate-entry` | Repeats another entry: the same job, payload, connection and zone, coming due at the same times |
| `async-schedule-hook` | Comes from a `schedule()` hook that returned a promise |
| `registration-closed` | Was declared or changed after registration closed, through a schedule kept past its module's hook |
| `no-queue` | Was declared in an application booted without the Queue module, where nothing would run it |

A scheduled job class is checked as a queued listener's is: it must be exported from a file the container scans, and the boot walks what it depends on, so a missing binding below it fails the boot too. Two job classes with one name in different modules are a mistake to avoid ([Jobs — Class names across modules](./jobs.md#class-names-across-modules)).

---

## App-wide schedules

A scheduled job that belongs to no one module goes in the shared module's `schedule()` hook, with its job in `shared/Application/Jobs/`:

```typescript
// shared/SharedModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { Schedule } from 'voltis/queue';
import { SendStatusReportJob } from '@shared/Application/Jobs/SendStatusReportJob';

export class SharedModule extends Module
{
    public register(_container: ServiceContainer): void
    {
    }

    public override schedule(schedule: Schedule): void
    {
        schedule.job(SendStatusReportJob).weekdaysAt('08:00').timezone('Europe/London');
    }
}
```

The `JobKernel` file declares how jobs' failures are handled, never what runs when ([Failures and retries](./failures-and-retries.md#mapping-a-handler-in-the-jobkernel)).

---

## Each customer's own time zone

An entry is read in one zone, so "09:00 for every customer, in their own zone" is not one entry per customer. Instead, an entry that runs often enough to meet every zone's 09:00 queues a job that finds the customers whose 09:00 has come, and queues each one's work:

```typescript
// Illustrative — in a DigestsModule's schedule() hook
schedule.job(QueueMorningDigestsJob).everyFifteenMinutes();
```

```typescript
// modules/Digests/Application/Jobs/QueueMorningDigestsJob.ts
import { Clock } from 'voltis/datetime';
import { Job } from '@shared/Application/Jobs/Job';
import type { DigestRecipientsInterface } from '@modules/Digests/Application/Contracts/DigestRecipientsInterface';
import { SendMorningDigestJob } from '@modules/Digests/Application/Jobs/SendMorningDigestJob';

export class QueueMorningDigestsJob extends Job
{
    public constructor(private readonly recipients: DigestRecipientsInterface)
    {
        super();
    }

    public async handle(): Promise<void>
    {
        // The customers whose local time has reached 09:00 and who have had no digest today.
        const customerIds = await this.recipients.dueForMorningDigest(Clock.now());

        for (const customerId of customerIds)
        {
            await this.queue(SendMorningDigestJob, { customerId: customerId });
        }
    }
}
```

Every fifteen minutes reaches the zones whose offset from UTC is a whole hour, and those offset by a half or a quarter hour too. Choosing customers who have had no digest today, rather than those whose time is exactly 09:00, means a run that is late, or missed and queued once at a worker's start, still reaches everyone, and `SendMorningDigestJob` records each digest it sends, so no customer gets two.

---

## Seeing the schedule

`queue:stats` lists each entry on its connection, the framework's own included (the hourly prune of finished jobs, of expired sessions, [Sessions — The scheduled prune](../session/commands-and-pruning.md#the-scheduled-prune), and of the mail history while it is kept, [Mail — The mail history](../mail/mail-history.md)): its expression and zone, when the last run a worker queued was due, and when the next is due. It warns when a run came due more than 10 minutes ago and no worker queued it, and when an entry is on a connection no worker can serve ([Inspecting the queue](./inspecting-the-queue.md#queuestats)).

A worker that runs the schedule logs `The queue worker is running the schedule.` on the `Queue` channel as it starts, and a line at debug level for each run it queues.

---

## Related

- [Modules](../core-concepts/modules.md#the-schedule-hook) — the `schedule()` hook in the module lifecycle.
- [Queueing](./queueing.md) — the options and payload `schedule.job()` takes, as a `queue()` call does.
- [Workers](./workers.md) — the processes that queue each run and run its job.
- [Inspecting the queue](./inspecting-the-queue.md) — the schedule in `queue:stats`, and the schedules table.
- [Timezones and DST](../datetime/timezones.md) — IANA zones, `app.timezone`, and daylight saving in the DateTime module.
- [Errors](./errors.md) — `ScheduleDefinitionError` and the rest of the queue's errors.
- [Mail — The mail history](../mail/mail-history.md) — the hourly prune of the mail history, one of the framework's own entries.
