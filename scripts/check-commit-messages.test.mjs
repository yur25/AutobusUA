import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { URL, fileURLToPath } from "node:url";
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

    it("rejects an empty subject alongside a valid commit in a real Git range", () => {
        const directory = mkdtempSync(join(tmpdir(), "autobusua-commit-check-"));
        const git = (...args) =>
            execFileSync("git", args, {
                cwd: directory,
                encoding: "utf8",
                env: {
                    ...process.env,
                    GIT_AUTHOR_NAME: "CI Test",
                    GIT_AUTHOR_EMAIL: "ci@example.invalid",
                    GIT_COMMITTER_NAME: "CI Test",
                    GIT_COMMITTER_EMAIL: "ci@example.invalid",
                },
            }).trim();
        try {
            git("init", "--quiet");
            git("commit", "--quiet", "--allow-empty", "-m", "chore: base");
            const base = git("rev-parse", "HEAD");
            git("commit", "--quiet", "--allow-empty", "--allow-empty-message", "-m", "");
            const emptyHead = git("rev-parse", "HEAD");
            git("commit", "--quiet", "--allow-empty", "-m", "docs: valid message");
            const head = git("rev-parse", "HEAD");
            const result = spawnSync(
                process.execPath,
                [fileURLToPath(new URL("./check-commit-messages.mjs", import.meta.url))],
                {
                    cwd: directory,
                    encoding: "utf8",
                    env: { ...process.env, PR_BASE_SHA: base, PR_HEAD_SHA: head },
                },
            );
            expect(result.status).toBe(1);
            expect(result.stderr).toContain('  ""');
            const emptyOnly = spawnSync(
                process.execPath,
                [fileURLToPath(new URL("./check-commit-messages.mjs", import.meta.url))],
                {
                    cwd: directory,
                    encoding: "utf8",
                    env: { ...process.env, PR_BASE_SHA: base, PR_HEAD_SHA: emptyHead },
                },
            );
            expect(emptyOnly.status).toBe(1);
            expect(emptyOnly.stderr).toContain('  ""');
            const validOnly = spawnSync(
                process.execPath,
                [fileURLToPath(new URL("./check-commit-messages.mjs", import.meta.url))],
                {
                    cwd: directory,
                    encoding: "utf8",
                    env: { ...process.env, PR_BASE_SHA: `${head}^`, PR_HEAD_SHA: head },
                },
            );
            expect(validOnly.status).toBe(0);
            expect(validOnly.stdout).toContain("Validated 1 commit message(s).");
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });
});
