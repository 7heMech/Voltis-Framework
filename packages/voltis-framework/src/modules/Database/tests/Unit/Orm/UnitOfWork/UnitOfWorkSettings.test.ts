import { describe, expect, test } from "bun:test";

import { UnitOfWorkSettings } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";

/**
 * The `database.orm` settings as the unit of work reads them at boot,
 * after the validator has judged the block: every key optional, its
 * default applied where it is read, and the after-commit failure mode
 * taken from the transactions block, as the transaction runner takes it.
 */

describe("UnitOfWorkSettings.fromConfig()", () => {
    test("with no orm block, the named defaults apply: a threshold of 10,000 and no unstaged-change report in production", () => {
        const settings = UnitOfWorkSettings.fromConfig(undefined, undefined, true);

        expect(UnitOfWorkSettings.DEFAULT_TRACKED_OBJECT_WARNING_THRESHOLD).toBe(10_000);
        expect(UnitOfWorkSettings.DEFAULT_WARN_UNSTAGED_CHANGES_IN_PRODUCTION).toBe(false);
        expect(settings.trackedObjectWarningThreshold).toBe(UnitOfWorkSettings.DEFAULT_TRACKED_OBJECT_WARNING_THRESHOLD);
        expect(settings.warnUnstagedChangesInProduction).toBe(UnitOfWorkSettings.DEFAULT_WARN_UNSTAGED_CHANGES_IN_PRODUCTION);
        expect(settings.isProductionEnvironment).toBe(true);
    });

    test("an empty orm block takes the same defaults", () => {
        const settings = UnitOfWorkSettings.fromConfig({}, {}, false);

        expect(settings.trackedObjectWarningThreshold).toBe(10_000);
        expect(settings.warnUnstagedChangesInProduction).toBe(false);
    });

    test("a configured threshold is taken as given, and null stays null, turning the warning off rather than falling back to the default", () => {
        expect(UnitOfWorkSettings.fromConfig({ trackedObjectWarningThreshold: 25 }, undefined, false).trackedObjectWarningThreshold).toBe(25);
        expect(UnitOfWorkSettings.fromConfig({ trackedObjectWarningThreshold: null }, undefined, false).trackedObjectWarningThreshold).toBeNull();
    });

    test("warnUnstagedChangesInProduction is taken as given", () => {
        expect(UnitOfWorkSettings.fromConfig({ warnUnstagedChangesInProduction: true }, undefined, true).warnUnstagedChangesInProduction).toBe(true);
    });

    test("the after-commit failure mode comes from database.transactions.afterCommitHookFailure, and is Log when that is absent, as the transaction runner's default is", () => {
        const configuredSettings = UnitOfWorkSettings.fromConfig(undefined, { afterCommitHookFailure: AfterCommitHookFailureMode.Throw }, false);
        const defaultedSettings = UnitOfWorkSettings.fromConfig({ trackedObjectWarningThreshold: 5 }, {}, false);

        expect(configuredSettings.afterCommitHookFailureMode).toBe(AfterCommitHookFailureMode.Throw);
        expect(defaultedSettings.afterCommitHookFailureMode).toBe(AfterCommitHookFailureMode.Log);
    });

    test.each([
        [false, false, true],
        [false, true, true],
        [true, false, false],
        [true, true, true],
    ] as const)("production: %p, unstaged changes in production: %p — the request-end report looks for unstaged changes: %p", (isProductionEnvironment, warnUnstagedChangesInProduction, reportsUnstagedChanges) => {
        const settings = UnitOfWorkSettings.fromConfig({ warnUnstagedChangesInProduction }, undefined, isProductionEnvironment);

        expect(settings.reportsUnstagedChanges).toBe(reportsUnstagedChanges);
    });
});
