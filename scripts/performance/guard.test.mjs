import { describe, expect, it } from "vitest";
import {
    assertSafePerformanceDatabaseUrl,
    isLocalDockerEndpoint,
    performancePhone,
    performanceUuid,
} from "./guard.mjs";
import { performanceBaseUrl } from "../../performance/k6/http-guard.js";

describe("performance environment guards", () => {
    it("accepts only the dedicated local performance database target", () => {
        expect(
            assertSafePerformanceDatabaseUrl(
                "postgresql://user:password@127.0.0.1:55433/autobusua_perf",
            ).pathname,
        ).toBe("/autobusua_perf");

        for (const target of [
            "postgresql://user:password@example.com:55433/autobusua_perf",
            "postgresql://user:password@127.0.0.1:55432/autobusua_perf",
            "postgresql://user:password@127.0.0.1:55433/autobusua_test",
            "postgresql://user:password@127.0.0.1:55433/autobusua_perf?host=example.com",
            "https://127.0.0.1:55433/autobusua_perf",
        ]) {
            expect(() => assertSafePerformanceDatabaseUrl(target)).toThrow(
                "restricted to the local autobusua_perf database",
            );
        }
    });

    it("generates stable non-overlapping fixture IDs and valid Ukrainian phones", () => {
        expect(performanceUuid(2, 0)).toBe("00000000-0000-4000-8000-000200000000");
        expect(performanceUuid(2, 0)).toBe(performanceUuid(2, 0));
        expect(performanceUuid(3, 0)).not.toBe(performanceUuid(2, 0));
        expect(performancePhone(1)).toBe("+380000000001");
    });

    it("allows only the app service and dedicated loopback performance URL", () => {
        expect(performanceBaseUrl()).toBe("http://127.0.0.1:33001");
        expect(performanceBaseUrl("http://app:10000")).toBe("http://app:10000");

        for (const target of [
            "https://staging.example.com",
            "http://127.0.0.1:3000",
            "http://localhost:33001",
            "http://app:10000/path",
        ]) {
            expect(() => performanceBaseUrl(target)).toThrow(
                "restricted to the Compose app or local performance port",
            );
        }
    });

    it("allows only local Docker daemon endpoints", () => {
        expect(isLocalDockerEndpoint("npipe:////./pipe/dockerDesktopLinuxEngine")).toBe(true);
        expect(isLocalDockerEndpoint("unix:///var/run/docker.sock")).toBe(true);
        expect(isLocalDockerEndpoint("npipe:////remotehost/pipe/docker_engine")).toBe(false);
        expect(isLocalDockerEndpoint("unix://remotehost/var/run/docker.sock")).toBe(false);
        expect(isLocalDockerEndpoint("tcp://127.0.0.1:2375")).toBe(false);
        expect(isLocalDockerEndpoint("tcp://docker.example.com:2375")).toBe(false);
        expect(isLocalDockerEndpoint("ssh://user@docker.example.com")).toBe(false);
    });
});
