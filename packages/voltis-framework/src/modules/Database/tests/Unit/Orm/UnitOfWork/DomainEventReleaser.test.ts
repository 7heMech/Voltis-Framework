import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { PersistenceRegistry } from "#voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { RequestOwnedObjectMarker } from "#voltis/modules/Database/Orm/UnitOfWork/RequestOwnedObjectMarker";
import { RollbackJournal } from "#voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import { ScopeEndReporter } from "#voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { UnitOfWorkSettings } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { DomainEventNotReleasedError } from "#voltis/modules/Domain/Errors/DomainEventNotReleasedError";
import { DomainEventDispatchError } from "#voltis/modules/Events/Errors/DomainEventDispatchError";
import { EventPayloadError } from "#voltis/modules/Events/Errors/EventPayloadError";
import { InvalidEventError } from "#voltis/modules/Events/Errors/InvalidEventError";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import {
    AuditNoteRepository,
    Basket,
    BasketCreated,
    BasketRenamed,
    BasketReportedEvent,
} from "#voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { EventRecorder } from "#voltis/modules/Testing/Internal/Events/EventRecorder";
import { TestEventDispatcher } from "#voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import type { CommitEventCapture } from "#voltis/modules/Database/Orm/Types/CommitEventCapture";
import type { CommitPlan } from "#voltis/modules/Database/Orm/Types/CommitPlan";
import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { DomainEventReleaser } from "#voltis/modules/Database/Orm/UnitOfWork/DomainEventReleaser";
import type { TransactionHook } from "#voltis/modules/Database/Types/TransactionHook";
import type { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";

/**
 * The releaser on its own, with the commit's verdicts handed to it: what
 * a commit captures when it is planned, and the held domain event it
 * refuses there, one with listeners holding an object the ORM handed
 * out; what it takes once its writes
 * stand — from each root it wrote or tracks and whose id is assigned,
 * the captured events the root still holds, matched by identity, each
 * stamped with the root's id — and the hooks it hands back, the releases ahead of the
 * declared events. It reaches cases the public API refuses today, such
 * as a root with its own id that a commit took without writing, so each
 * of its rules is pinned here even where no commit can reach it.
 */

class AuditNoteBindingRepository extends AuditNoteRepository
{
    public exposedBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

/** Stands in for an aggregate repository's mapping: the releaser reads only whether there is one. */
class BasketMapping {}

const AUDIT_NOTE_BINDING = new AuditNoteBindingRepository().exposedBinding();
const BASKET_BINDING: PersistenceBinding = { ...AUDIT_NOTE_BINDING, mapping: BasketMapping };

const settings = UnitOfWorkSettings.fromConfig(undefined, undefined, false);
const store = new RequestScopedInstanceStore();
const state = UnitOfWorkState.forStore(store, store, new PersistenceRegistry(), new ScopeEndReporter(settings), settings);

/** The journal of a commit that stands once it returns, which records nothing. */
const STANDING_JOURNAL = RollbackJournal.forStandingCommit(state);

/** A releaser whose dispatcher's listeners record every basket event and report. */
function recordingReleaser(): { readonly releaser: DomainEventReleaser; readonly recorder: EventRecorder }
{
    const recorder = new EventRecorder();
    const releaser = TestEventDispatcher.releaserFor(createTestServiceContainer(), (events) =>
    {
        events.listen(BasketCreated, recorder.listenerFor("created"));
        events.listen(BasketRenamed, recorder.listenerFor("renamed"));
        events.listen(BasketReportedEvent, recorder.listenerFor("reported"));
    });

    return { releaser: releaser, recorder: recorder };
}

/** A plan that takes `stagedObjects` under `binding`, writing nothing. */
function planTaking(stagedObjects: readonly object[], binding: PersistenceBinding = BASKET_BINDING): CommitPlan
{
    return {
        outcome: "nothing-to-write",
        committedEntries: stagedObjects.map((stagedObject) => ({
            stagedObject: stagedObject,
            binding: binding,
            operation: "save",
            transactionSession: null,
        })),
    };
}

/** Runs hooks one after another, as the after-commit runner does. */
async function runHooks(hooks: readonly TransactionHook[]): Promise<void>
{
    for (const hook of hooks)
    {
        await hook();
    }
}

/** The labels of the renames delivered, in order. */
function renamedLabels(recorder: EventRecorder): readonly string[]
{
    return recorder.events().filter((event) => event instanceof BasketRenamed).map((event) => (event as BasketRenamed).label);
}

/** The labels of `events`, each a rename, in order. */
function renamedLabelsOf(events: readonly DomainEvent[]): readonly string[]
{
    return events.map((event) => (event as BasketRenamed).label);
}

/** Every commit took and wrote what it was given. */
const WRITTEN_OR_TRACKED = (): boolean => true;

/**
 * Stands in for an object the ORM handed out: it answers the marker
 * every such object answers, which is all the event guard reads.
 */
function standInForARow(): object
{
    return { [RequestOwnedObjectMarker.KEY]: true };
}

describe("DomainEventReleaser", () => {
    describe("capture() — what a commit captures as it is planned", () => {
        test("each aggregate root it takes, with the very events it holds now, oldest first; a root holding none is left out", () => {
            const { releaser } = recordingReleaser();
            const renamedTwice = Basket.reconstitute(1, "weekly", []);
            const untouched = Basket.reconstitute(2, "spare", []);

            const firstRename = renamedTwice.rename("first");
            const secondRename = renamedTwice.rename("second");

            const capture = releaser.capture(planTaking([renamedTwice, untouched]), undefined);

            expect(capture.capturedRoots).toHaveLength(1);
            expect(capture.capturedRoots[0]!.root).toBe(renamedTwice);
            expect(capture.capturedRoots[0]!.events).toHaveLength(2);
            expect(capture.capturedRoots[0]!.events[0]).toBe(firstRename);
            expect(capture.capturedRoots[0]!.events[1]).toBe(secondRename);
            expect(capture.declaredEvents).toBeNull();
        });

        test("the captured events are a copy: one the root records after the capture is not among them", () => {
            const { releaser } = recordingReleaser();
            const basket = Basket.reconstitute(1, "weekly", []);

            basket.rename("captured");

            const capture = releaser.capture(planTaking([basket]), undefined);

            basket.rename("recorded later");

            expect(renamedLabelsOf(capture.capturedRoots[0]!.events)).toEqual(["captured"]);
        });

        test("a row the commit takes is never captured, even one holding domain events, since a table repository's mapping has none", () => {
            const { releaser } = recordingReleaser();
            const basketUnderARowBinding = Basket.reconstitute(1, "weekly", []);

            basketUnderARowBinding.rename("as a row");

            expect(releaser.capture(planTaking([basketUnderARowBinding], AUDIT_NOTE_BINDING), undefined).capturedRoots).toEqual([]);
        });

        test("a declared array is copied, so the caller's later change to it changes nothing, while a function is kept to be called later", () => {
            const { releaser } = recordingReleaser();
            const declared: DispatchableEvent[] = [new BasketReportedEvent(1)];
            const declaredFunction = (): readonly DispatchableEvent[] => [new BasketReportedEvent(2)];

            const arrayCapture = releaser.capture(planTaking([]), declared);

            declared.push(new BasketReportedEvent(3));

            expect(arrayCapture.declaredEvents).toHaveLength(1);
            expect(releaser.capture(planTaking([]), declaredFunction).declaredEvents).toBe(declaredFunction);
        });

        test("a held domain event with listeners that holds an object the ORM handed out is refused with EventPayloadError, whichever root and event holds it", () => {
            const { releaser } = recordingReleaser();
            const cleanRoot = Basket.reconstitute(1, "weekly", []);
            const holdingRoot = Basket.reconstitute(2, "spare", []);

            cleanRoot.rename("clean");
            holdingRoot.rename("clean too");
            Object.assign(holdingRoot.rename("holding a row"), { requestedBy: standInForARow() });

            const refusal = FailureCapture.thrown(() => releaser.capture(planTaking([cleanRoot, holdingRoot]), undefined), EventPayloadError);

            expect([refusal.eventName, refusal.fieldPath]).toEqual(["BasketRenamed", "requestedBy"]);
            expect(refusal.message).toStartWith("BasketRenamed.requestedBy holds an object the ORM handed out");
        });

        test("a held domain event of a class nothing listens to is not looked at, so capture() takes it though it holds such an object", () => {
            const releaserWithoutListeners = TestEventDispatcher.releaserFor(createTestServiceContainer());
            const basket = Basket.reconstitute(1, "weekly", []);
            const renamed = basket.rename("holding a row");

            Object.assign(renamed, { requestedBy: standInForARow() });

            const capture = releaserWithoutListeners.capture(planTaking([basket]), undefined);

            expect(capture.capturedRoots).toHaveLength(1);
            expect(capture.capturedRoots[0]!.events[0]).toBe(renamed);
        });
    });

    describe("release() — what a commit takes once its writes stand", () => {
        test("each captured root's events, oldest first, stamped with its id, delivered by the hooks in commit order, ahead of the declared events", async () => {
            const { releaser, recorder } = recordingReleaser();
            const first = Basket.reconstitute(1, "weekly", []);
            const second = Basket.reconstitute(2, "spare", []);

            first.rename("first one");
            first.rename("first two");
            second.rename("second one");

            const capture = releaser.capture(planTaking([first, second]), [new BasketReportedEvent(9)]);
            const hooks = releaser.release(capture, WRITTEN_OR_TRACKED, STANDING_JOURNAL);

            // Taking delivers nothing: the hooks do.
            expect(recorder.deliveries()).toEqual([]);
            expect(hooks).toHaveLength(4);

            await runHooks(hooks);

            expect(recorder.timeline()).toEqual([
                "renamed: BasketRenamed",
                "renamed: BasketRenamed",
                "renamed: BasketRenamed",
                "reported: BasketReportedEvent",
            ]);
            expect(renamedLabels(recorder)).toEqual(["first one", "first two", "second one"]);
            expect(recorder.events().slice(0, 3).map((event) => (event as DomainEvent).getAggregateId())).toEqual([1, 1, 2]);
            expect(first.pullDomainEvents()).toEqual([]);
        });

        test("a root the commit neither wrote nor tracks keeps its events, unstamped, though its id is assigned", async () => {
            const { releaser, recorder } = recordingReleaser();
            const neverWritten = Basket.reconstitute(7, "own id", []);
            const kept = neverWritten.rename("never written");

            const hooks = releaser.release(releaser.capture(planTaking([neverWritten]), undefined), () => false, STANDING_JOURNAL);

            await runHooks(hooks);

            expect(hooks).toEqual([]);
            expect(recorder.deliveries()).toEqual([]);
            expect(neverWritten.pullDomainEvents()).toEqual([kept]);
            expect(FailureCapture.thrown(() => kept.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketRenamed");
        });

        test("a root whose id is still pending keeps its events, though the commit says it wrote it", async () => {
            const { releaser, recorder } = recordingReleaser();
            const pending = Basket.create("fresh");

            const hooks = releaser.release(releaser.capture(planTaking([pending]), undefined), WRITTEN_OR_TRACKED, STANDING_JOURNAL);

            expect(hooks).toEqual([]);
            expect(recorder.deliveries()).toEqual([]);
            expect(pending.pullDomainEvents().map((event) => event.constructor)).toEqual([BasketCreated]);
        });

        test("only the captured events: one recorded after the commit was planned stays for the next commit", async () => {
            const { releaser, recorder } = recordingReleaser();
            const basket = Basket.reconstitute(1, "weekly", []);

            basket.rename("captured");

            const capture = releaser.capture(planTaking([basket]), undefined);
            const recordedLater = basket.rename("recorded later");

            await runHooks(releaser.release(capture, WRITTEN_OR_TRACKED, STANDING_JOURNAL));

            expect(renamedLabels(recorder)).toEqual(["captured"]);
            expect(basket.pullDomainEvents()).toEqual([recordedLater]);
        });

        test("regression: events pulled after the plan and new ones recorded since are told apart by identity, so the new ones wait for the next commit rather than taking the pulled ones' place", async () => {
            const { releaser, recorder } = recordingReleaser();
            const basket = Basket.reconstitute(1, "weekly", []);

            basket.rename("captured one");
            basket.rename("captured two");

            const capture = releaser.capture(planTaking([basket]), undefined);
            const pulled = basket.pullDomainEvents();
            const recordedSince = [basket.rename("recorded since one"), basket.rename("recorded since two")];

            const hooks = releaser.release(capture, WRITTEN_OR_TRACKED, STANDING_JOURNAL);

            await runHooks(hooks);

            expect(hooks).toEqual([]);
            expect(recorder.deliveries()).toEqual([]);
            expect(renamedLabelsOf(pulled)).toEqual(["captured one", "captured two"]);
            expect(basket.pullDomainEvents()).toEqual(recordedSince);
            expect(FailureCapture.thrown(() => recordedSince[0]!.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketRenamed");
        });

        test("one captured event pulled and the other kept: only the kept one is released, and an event recorded since stays", async () => {
            const { releaser, recorder } = recordingReleaser();
            const basket = Basket.reconstitute(1, "weekly", []);

            basket.rename("pulled");
            basket.rename("kept");

            const capture = releaser.capture(planTaking([basket]), undefined);
            const [, keptEvent] = basket.pullDomainEvents();

            basket.recordAgain(keptEvent as BasketRenamed);

            const recordedSince = basket.rename("recorded since");

            await runHooks(releaser.release(capture, WRITTEN_OR_TRACKED, STANDING_JOURNAL));

            expect(renamedLabels(recorder)).toEqual(["kept"]);
            expect(basket.pullDomainEvents()).toEqual([recordedSince]);
        });

        test("a declared function is called once, when the release runs, and its events delivered after the releases, in its order", async () => {
            const { releaser, recorder } = recordingReleaser();
            const basket = Basket.reconstitute(1, "weekly", []);
            let calls = 0;

            basket.rename("monthly");

            const capture = releaser.capture(planTaking([basket]), () =>
            {
                calls += 1;

                return [new BasketReportedEvent(1), new BasketReportedEvent(2)];
            });

            expect(calls).toBe(0);

            const hooks = releaser.release(capture, WRITTEN_OR_TRACKED, STANDING_JOURNAL);

            expect(calls).toBe(1);

            await runHooks(hooks);

            expect(recorder.timeline()).toEqual(["renamed: BasketRenamed", "reported: BasketReportedEvent", "reported: BasketReportedEvent"]);
            expect(recorder.events().slice(1).map((event) => (event as BasketReportedEvent).basketId)).toEqual([1, 2]);
        });

        test("a declared function that throws becomes one hook that throws its error, behind the releases, rather than a failure of release() itself", async () => {
            const { releaser, recorder } = recordingReleaser();
            const basket = Basket.reconstitute(1, "weekly", []);

            basket.rename("monthly");

            const hooks = releaser.release(releaser.capture(planTaking([basket]), () =>
            {
                throw new RangeError("the report could not be built");
            }), WRITTEN_OR_TRACKED, STANDING_JOURNAL);

            expect(hooks).toHaveLength(2);

            await hooks[0]!();

            expect((await FailureCapture.rejection(async () => await hooks[1]!(), RangeError)).message).toBe("the report could not be built");
            expect(renamedLabels(recorder)).toEqual(["monthly"]);
        });
    });

    describe("drop() and countHandedOn() — a commit that hands nothing on", () => {
        test("drop() takes the captured events off every captured root, written or not, and counts them with a declared array's events", () => {
            const { releaser, recorder } = recordingReleaser();
            const first = Basket.reconstitute(1, "weekly", []);
            const second = Basket.reconstitute(2, "spare", []);

            first.rename("one");
            first.rename("two");
            second.rename("three");

            const droppedCount = releaser.drop(releaser.capture(planTaking([first, second]), [new BasketReportedEvent(1)]));

            expect(droppedCount).toBe(4);
            expect([first.pullDomainEvents(), second.pullDomainEvents()]).toEqual([[], []]);
            expect(recorder.deliveries()).toEqual([]);
        });

        test("drop() takes and counts only the captured events a root still holds: one pulled is not counted, and one recorded since stays", () => {
            const { releaser } = recordingReleaser();
            const basket = Basket.reconstitute(1, "weekly", []);

            basket.rename("one");
            basket.rename("two");

            const capture = releaser.capture(planTaking([basket]), undefined);
            const [, keptEvent] = basket.pullDomainEvents();

            basket.recordAgain(keptEvent as BasketRenamed);

            const recordedSince = basket.rename("recorded since");

            expect(releaser.drop(capture)).toBe(1);
            expect(basket.pullDomainEvents()).toEqual([recordedSince]);
        });

        test("drop() never calls a declared function, which counts as no event", () => {
            const { releaser } = recordingReleaser();
            let calls = 0;

            const droppedCount = releaser.drop(releaser.capture(planTaking([]), () =>
            {
                calls += 1;

                return [new BasketReportedEvent(1)];
            }));

            expect([droppedCount, calls]).toEqual([0, 0]);
        });

        test("countHandedOn() counts the same, without touching a root: each keeps its events", () => {
            const { releaser } = recordingReleaser();
            const basket = Basket.reconstitute(1, "weekly", []);
            let calls = 0;

            basket.rename("one");
            basket.rename("two");

            const arrayCapture = releaser.capture(planTaking([basket]), [new BasketReportedEvent(1)]);
            const functionCapture: CommitEventCapture = releaser.capture(planTaking([basket]), () =>
            {
                calls += 1;

                return [];
            });

            expect(releaser.countHandedOn(arrayCapture)).toBe(3);
            expect(releaser.countHandedOn(functionCapture)).toBe(2);
            expect(calls).toBe(0);
            expect(basket.pullDomainEvents()).toHaveLength(2);
        });
    });

    describe("requireDeclarable() and dispatchOutsideAnyScope()", () => {
        test("requireDeclarable() passes no declaration, and a function without calling it, and refuses an array holding a domain event or a non-event", () => {
            const { releaser } = recordingReleaser();
            let calls = 0;

            releaser.requireDeclarable(undefined);
            releaser.requireDeclarable(() =>
            {
                calls += 1;

                return [];
            });

            expect(calls).toBe(0);
            expect(FailureCapture.thrown(() => releaser.requireDeclarable([new BasketReportedEvent(1), new BasketRenamed("forged")]), DomainEventDispatchError).eventName).toBe("BasketRenamed");
            // @ts-expect-error — a string where an event goes, as untyped code could pass one.
            expect(FailureCapture.thrown(() => releaser.requireDeclarable(["an event"]), InvalidEventError).receivedKind).toBe("a string");
        });

        test("dispatchOutsideAnyScope() does nothing with no declaration, and calls a declared function once, delivering its list", async () => {
            const { releaser, recorder } = recordingReleaser();
            let calls = 0;

            await releaser.dispatchOutsideAnyScope(undefined);
            await releaser.dispatchOutsideAnyScope(() =>
            {
                calls += 1;

                return [new BasketReportedEvent(5)];
            });

            expect(calls).toBe(1);
            expect(recorder.timeline()).toEqual(["reported: BasketReportedEvent"]);
        });
    });
});
