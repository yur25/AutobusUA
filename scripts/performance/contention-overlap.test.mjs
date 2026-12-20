import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { analyzePurchaseOverlap } from "./contention-overlap.mjs";

async function analyze(durations, statuses = ["201", "409", "409", "409", "409"], successes = 1) {
    const directory = await mkdtemp(join(tmpdir(), "autobusua-overlap-"));
    const file = join(directory, "samples.json.gz");
    try {
        const lines = durations.map((duration, index) =>
            JSON.stringify({
                type: "Point",
                metric: "http_req_duration",
                data: {
                    time: `2026-12-15T12:00:0${index}.000Z`,
                    value: duration,
                    tags: {
                        endpoint: "tickets.purchase",
                        batch: "0",
                        status: statuses[index],
                    },
                },
            }),
        );
        await writeFile(file, gzipSync(`${lines.join("\n")}\n`));
        return await analyzePurchaseOverlap(file, 1, successes);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

describe("last-seat overlap", () => {
    it("accepts overlapping purchase requests", async () => {
        await expect(analyze([2000, 2000, 2000, 2000, 2000])).resolves.toMatchObject({
            batches: 1,
            overlappingBatches: 1,
            maxOverlappingPurchases: 2,
        });
    });

    it("rejects batches with sequential purchases", async () => {
        await expect(analyze([10, 10, 10, 10, 10])).rejects.toThrow("overlapping purchases");
    });

    it("rejects batches with more than one successful purchase", async () => {
        await expect(
            analyze([2000, 2000, 2000, 2000, 2000], ["201", "201", "409", "409", "409"]),
        ).rejects.toThrow("invalid purchase outcome");
    });

    it("accepts five successes in the comparison scenario", async () => {
        await expect(
            analyze([2000, 2000, 2000, 2000, 2000], Array(5).fill("201"), 5),
        ).resolves.toMatchObject({ batches: 1, overlappingBatches: 1 });
    });
});
