import { URL } from "node:url";

export const PERFORMANCE_DATABASE_URL =
    "postgresql://autobusua:performance-local-only@127.0.0.1:55433/autobusua_perf";

export function isLocalDockerEndpoint(endpoint) {
    try {
        const url = new URL(endpoint);
        return (
            ((url.protocol === "unix:" && !url.hostname && url.pathname.startsWith("/")) ||
                (url.protocol === "npipe:" && /^npipe:\/{4}\.\/pipe\/[\w.-]+$/i.test(endpoint))) &&
            !url.username &&
            !url.password &&
            !url.search &&
            !url.hash
        );
    } catch {
        return false;
    }
}

export function assertSafePerformanceDatabaseUrl(connectionString) {
    let url;
    try {
        url = new URL(connectionString);
    } catch (error) {
        throw new Error("Performance database URL is invalid", { cause: error });
    }

    if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        !["127.0.0.1", "localhost"].includes(url.hostname) ||
        url.port !== "55433" ||
        decodeURIComponent(url.pathname.slice(1)) !== "autobusua_perf" ||
        url.search !== "" ||
        url.hash !== ""
    ) {
        throw new Error(
            "Performance tools are restricted to the local autobusua_perf database on port 55433",
        );
    }

    return url;
}

export function performanceUuid(namespace, index) {
    if (!Number.isInteger(namespace) || namespace < 1 || namespace > 9) {
        throw new Error("Performance UUID namespace must be between 1 and 9");
    }
    if (!Number.isSafeInteger(index) || index < 0 || index >= 0x100000000) {
        throw new Error("Performance UUID index is out of range");
    }

    const suffix = (namespace * 0x100000000 + index).toString(16).padStart(12, "0");
    return `00000000-0000-4000-8000-${suffix}`;
}

export function performancePhone(index) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= 1_000_000_000) {
        throw new Error("Performance phone index is out of range");
    }
    return `+380${String(index).padStart(9, "0")}`;
}
