import { describe, expect, test } from "bun:test";

import { DidYouMean } from "@voltis/modules/Console/Rendering/DidYouMean";

/**
 * The suggestion contract: namespace completion (`key` suggests every
 * `key:*` command) merged ahead of Levenshtein matches within
 * `max(1, floor(input.length / 3))`, capped at three, closest first.
 */
describe("DidYouMean", () => {
    describe("distance threshold — max(1, floor(input.length / 3))", () => {
        test("a one-edit typo of a short name is suggested; a distant sibling is not", () => {
            // "buil" (length 4) → threshold max(1, 1) = 1.
            // "build" is one insertion away — inside.
            // "builders" is four edits away — outside.
            const suggestions = DidYouMean.suggest("buil", ["build", "builders"]);

            expect(suggestions).toEqual(["build"]);
        });

        test("a long input widens the threshold: distance 4 is just inside floor(13 / 3) = 4, distance 5 just outside", () => {
            const input = "abcdefghijklm"; // length 13 → threshold 4

            const suggestions = DidYouMean.suggest(input, [
                "abcdefghi", // 4 deletions — exactly at the threshold
                "abcdefgh",  // 5 deletions — one past it
            ]);

            expect(suggestions).toEqual(["abcdefghi"]);
        });

        test("inputs shorter than three characters keep the floor threshold of 1", () => {
            // "bu" (length 2) → floor(2 / 3) = 0, clamped to 1.
            const suggestions = DidYouMean.suggest("bu", ["bud", "build"]);

            expect(suggestions).toEqual(["bud"]);
        });
    });

    describe("suggestion cap and ordering", () => {
        test("returns at most three suggestions, closest first, preserving candidate order on ties", () => {
            // "deploy" (length 6) → threshold 2. Distances:
            // deploys 1, deployer 2, deplo 1, depl 2 — four qualify.
            const suggestions = DidYouMean.suggest("deploy", ["deploys", "deployer", "deplo", "depl"]);

            expect(suggestions).toEqual(["deploys", "deplo", "deployer"]);
        });
    });

    describe("namespace completion", () => {
        test("a bare namespace suggests every command inside it, sorted alphabetically", () => {
            const suggestions = DidYouMean.suggest("calendar", [
                "calendar:sync",
                "calendar:list",
                "build",
            ]);

            expect(suggestions).toEqual(["calendar:list", "calendar:sync"]);
        });

        test("namespace completions fill the cap alphabetically when the namespace has more than three commands", () => {
            const suggestions = DidYouMean.suggest("key", [
                "key:rotate",
                "key:generate",
                "key:show",
                "key:audit",
            ]);

            expect(suggestions).toEqual(["key:audit", "key:generate", "key:rotate"]);
        });

        test("completions rank ahead of close Levenshtein matches even when the close match is nearer", () => {
            // "keys" is distance 1 from "key" (threshold 1) — but the
            // namespace completion still leads the merged list.
            const suggestions = DidYouMean.suggest("key", ["keys", "key:generate"]);

            expect(suggestions).toEqual(["key:generate", "keys"]);
        });

        test("completion requires the full namespace up to the colon — a partial prefix does not complete", () => {
            // "cal" is not "calendar", and the Levenshtein distance to
            // "calendar:sync" (10) is far past threshold 1 — nothing
            // qualifies on either signal.
            const suggestions = DidYouMean.suggest("cal", ["calendar:sync"]);

            expect(suggestions).toEqual([]);
        });
    });

    describe("no suggestions", () => {
        test("wildly wrong input produces an empty list rather than a stretch guess", () => {
            const suggestions = DidYouMean.suggest("zzzzzz", ["build", "serve", "compile"]);

            expect(suggestions).toEqual([]);
        });

        test("an empty candidate list produces an empty result", () => {
            const suggestions = DidYouMean.suggest("build", []);

            expect(suggestions).toEqual([]);
        });
    });

    describe("type-domain probes", () => {
        test("an empty input keeps the floor threshold, so only single-character candidates qualify", () => {
            // levenshtein("", candidate) is the candidate's length, and
            // the threshold clamps to 1 — "b" is in, "build" is out.
            const suggestions = DidYouMean.suggest("", ["b", "build"]);

            expect(suggestions).toEqual(["b"]);
        });

        test("surrogate-pair input is measured in UTF-16 code units and neither crashes nor over-suggests", () => {
            const emojiInput = "\u{1F642}"; // 🙂 — one code point, TWO code units

            expect(emojiInput.length).toBe(2);

            // Threshold max(1, floor(2 / 3)) = 1: the one-unit-longer
            // candidate qualifies; an unrelated ASCII name does not.
            expect(DidYouMean.suggest(emojiInput, [`${emojiInput}x`])).toEqual([`${emojiInput}x`]);
            expect(DidYouMean.suggest(emojiInput, ["build"])).toEqual([]);
        });

        test("a dash-prefixed token does not accidentally match the command it decorates", () => {
            // "-buil" is two edits from "build" (drop the dash, add the
            // final d) against a threshold of 1 — flag-looking input
            // never surfaces command suggestions by accident.
            const suggestions = DidYouMean.suggest("-buil", ["build"]);

            expect(suggestions).toEqual([]);
        });
    });

    describe("input-length short-circuit — the scan is skipped when no candidate could qualify", () => {
        test("an enormous argv token yields no suggestions — distance is lower-bounded by the length difference", () => {
            const enormousToken = "x".repeat(100_000);

            expect(DidYouMean.suggest(enormousToken, ["build", "compile", "key:generate"])).toEqual([]);
        });

        test("the short-circuit is never stricter than the real filter — a boundary-length near-miss still suggests", () => {
            // length 12 vs candidate length 10: difference 2 is inside the
            // max(1, floor(12 / 3)) = 4 threshold, and the true distance
            // (two trailing insertions) is 2 — the guard must let this
            // reach the scan and suggest.
            expect(DidYouMean.suggest("abcdefghijxx", ["abcdefghij"])).toEqual(["abcdefghij"]);
        });
    });
});
