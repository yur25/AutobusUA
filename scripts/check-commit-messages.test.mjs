import { describe, expect, it } from "vitest";
import { checkCommitMessages, isConventionalCommitMessage } from "./check-commit-messages.mjs";

describe("Conventional Commit validation", () => {
    it("accepts messages with and without a scope", () => {
        expect(isConventionalCommitMessage("feat: add health endpoint")).toBe(true);
        expect(isConventionalCommitMessage("fix(api): handle unavailable database")).toBe(true);
    });

    it("rejects malformed, empty, and blank descriptions", () => {
        expect(isConventionalCommitMessage("Feature: add health endpoint")).toBe(false);
        expect(isConventionalCommitMessage("feat(api): ")).toBe(false);
        expect(isConventionalCommitMessage("feat(): add health endpoint")).toBe(false);
    });

    it("fails when any commit message in the range is invalid", () => {
        expect(() => checkCommitMessages(["docs: update README", "just a message"])).toThrow(
            /just a message/,
        );
    });

    it("fails when the range contains no commits", () => {
        expect(() => checkCommitMessages([])).toThrow(/No commits found/);
    });
});
