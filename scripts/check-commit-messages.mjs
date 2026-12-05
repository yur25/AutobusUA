import console from "node:console";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const conventionalCommitPattern = /^[a-z][a-z0-9-]*(?:\([^)]+\))?: \S.*$/;

export function isConventionalCommitMessage(message) {
    return conventionalCommitPattern.test(message);
}

export function checkCommitMessages(messages) {
    if (messages.length === 0) {
        throw new Error("No commits found in the pull request range.");
    }

    const invalidMessages = messages.filter((message) => !isConventionalCommitMessage(message));
    if (invalidMessages.length > 0) {
        throw new Error(
            [
                "Commit messages must match Conventional Commits:",
                ...invalidMessages.map((message) => `  ${JSON.stringify(message)}`),
                "Expected: type(optional scope): description",
            ].join("\n"),
        );
    }
}

function main() {
    const baseSha = process.env.PR_BASE_SHA;
    const headSha = process.env.PR_HEAD_SHA;
    if (!baseSha || !headSha) {
        throw new Error("Set PR_BASE_SHA and PR_HEAD_SHA to the pull request commit range.");
    }

    const output = execFileSync("git", ["log", "-z", "--format=%s", `${baseSha}..${headSha}`], {
        encoding: "utf8",
    });
    const messages = output === "" ? [] : output.slice(0, -1).split("\0");

    checkCommitMessages(messages);
    console.log(`Validated ${messages.length} commit message(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        main();
    } catch (error) {
        console.error(error instanceof Error ? error.message : "Commit message validation failed.");
        process.exitCode = 1;
    }
}
