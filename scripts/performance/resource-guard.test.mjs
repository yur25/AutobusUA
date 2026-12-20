import { describe, expect, it } from "vitest";
import { checkResourceSamples } from "./resource-guard.mjs";

const sample = (appCpu, appMemory = "75MiB") =>
    `autobusua-performance-app-1,${appCpu}%,${appMemory} / 1GiB\n` +
    "autobusua-performance-postgres-1,5%,40MiB / 1GiB";

describe("performance resource guard", () => {
    it("stops after three consecutive high CPU samples, resetting after recovery", () => {
        const history = new Map();
        checkResourceSamples(sample(120), history);
        checkResourceSamples(sample(10), history);
        checkResourceSamples(sample(120), history);
        checkResourceSamples(sample(120), history);
        expect(() => checkResourceSamples(sample(120), history)).toThrow("100% CPU");
    });

    it("rejects excess memory or missing resource samples", () => {
        expect(() => checkResourceSamples(sample(5, "513MiB"), new Map())).toThrow("512 MiB");
        expect(() =>
            checkResourceSamples("autobusua-performance-app-1,2%,50MiB / 1GiB", new Map()),
        ).toThrow("missing");
    });
});
