import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";

export async function analyzePurchaseOverlap(path, expectedBatches, successfulPurchases = 1) {
    const groups = new Map();
    const input = createInterface({
        input: createReadStream(path).pipe(createGunzip()),
        crlfDelay: Infinity,
    });
    for await (const line of input) {
        const point = JSON.parse(line);
        if (point.type !== "Point" || point.metric !== "http_req_duration") continue;
        if (point.data.tags.endpoint !== "tickets.purchase") continue;
        const { batch, status } = point.data.tags;
        const fraction = /\.(\d+)Z$/.exec(point.data.time);
        const milliseconds = Date.parse(point.data.time);
        if (
            !/^\d+$/.test(batch ?? "") ||
            !fraction ||
            !Number.isFinite(milliseconds) ||
            !Number.isFinite(point.data.value) ||
            point.data.value < 0
        ) {
            throw new Error("Invalid last-seat purchase timing sample");
        }
        const end = milliseconds + Number(fraction[1].padEnd(9, "0").slice(3, 9)) / 1e6;
        const requests = groups.get(batch) ?? [];
        requests.push({ start: end - point.data.value, end, status });
        groups.set(batch, requests);
    }

    if (groups.size !== expectedBatches || groups.size === 0) {
        throw new Error("Last-seat raw samples do not match completed batch count");
    }
    let overlappingBatches = 0;
    let maxOverlappingPurchases = 0;
    for (const requests of groups.values()) {
        if (
            requests.length !== 5 ||
            requests.filter((request) => request.status === "201").length !== successfulPurchases ||
            requests.filter((request) => request.status === "409").length !==
                5 - successfulPurchases
        ) {
            throw new Error("Last-seat raw samples contain an invalid purchase outcome");
        }
        const events = requests.flatMap(({ start, end }) => [
            { time: start, delta: 1 },
            { time: end, delta: -1 },
        ]);
        events.sort((left, right) => left.time - right.time || left.delta - right.delta);
        let current = 0;
        let peak = 0;
        for (const event of events) {
            current += event.delta;
            peak = Math.max(peak, current);
        }
        if (peak >= 2) overlappingBatches += 1;
        maxOverlappingPurchases = Math.max(maxOverlappingPurchases, peak);
    }
    if (overlappingBatches !== groups.size) {
        throw new Error(
            `Only ${overlappingBatches} of ${groups.size} last-seat batches had overlapping purchases`,
        );
    }
    return { batches: groups.size, overlappingBatches, maxOverlappingPurchases };
}
