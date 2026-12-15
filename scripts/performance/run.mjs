import console from "node:console";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { Client } from "pg";
import { applyIndexOperation, loadIndexOperations } from "../apply-index-operations.mjs";
import {
    PERFORMANCE_DATABASE_URL,
    assertSafePerformanceDatabaseUrl,
    isLocalDockerEndpoint,
} from "./guard.mjs";
import { seedPerformanceDatabase } from "./seed.mjs";
import { checkResourceSamples } from "./resource-guard.mjs";
import {
    reserveLastSeat,
    selectComparisonTrips,
    selectContentionFixture,
    verifyLastSeat,
} from "./contention-fixture.mjs";
import { analyzePurchaseOverlap } from "./contention-overlap.mjs";
import { collectExplainPlans } from "./explain.mjs";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const composeFile = "performance/compose.yaml";
const projectName = "autobusua-performance";
const resultsDirectory = resolve(repositoryRoot, "performance/results");
const composeArgs = ["compose", "--project-name", projectName, "--file", composeFile];
const K6_VERSION = "0.55.0";
const PROFILES = ["browse", "protected", "write", "auth"];
const DATA_MUTATING_PROFILES = new Set(["write", "auth"]);
const BASELINE_DATASET = "large";
const PROFILE_RATE_PER_MINUTE = {
    browse: 1200,
    protected: 30,
    write: 6,
    auth: 12,
};

process.chdir(repositoryRoot);

function runProcess(command, args, { env = process.env, stdio = "inherit", signal } = {}) {
    return new Promise((resolvePromise, rejectPromise) => {
        const child = spawn(command, args, { cwd: repositoryRoot, env, stdio, signal });
        child.once("error", rejectPromise);
        child.once("exit", (code, signal) => {
            if (code === 0) {
                resolvePromise();
            } else {
                rejectPromise(
                    new Error(
                        `${command} ${args.join(" ")} exited with ${signal ? `signal ${signal}` : `code ${code}`}`,
                    ),
                );
            }
        });
    });
}

function dockerCompose(args, env = process.env, signal) {
    return runProcess("docker", [...composeArgs, ...args], { env, signal });
}

async function assertDockerAvailable() {
    let activeContext;
    try {
        const { stdout: contextOutput } = await execFileAsync("docker", ["context", "show"], {
            cwd: repositoryRoot,
            timeout: 10_000,
            windowsHide: true,
        });
        activeContext = process.env.DOCKER_CONTEXT || contextOutput.trim();
        if (!activeContext) throw new Error("Docker CLI returned an empty context name");
    } catch (error) {
        throw new Error("Unable to determine the active Docker context", { cause: error });
    }

    let contextEndpoint;
    try {
        const { stdout: endpointOutput } = await execFileAsync(
            "docker",
            ["context", "inspect", activeContext, "--format", "{{.Endpoints.docker.Host}}"],
            {
                cwd: repositoryRoot,
                timeout: 10_000,
                windowsHide: true,
            },
        );
        contextEndpoint = endpointOutput.trim();
    } catch (error) {
        throw new Error("Unable to inspect the active Docker context", { cause: error });
    }

    const configuredEndpoints = [contextEndpoint, process.env.DOCKER_HOST].filter(Boolean);
    if (!configuredEndpoints.every(isLocalDockerEndpoint)) {
        throw new Error(
            "Performance commands require a local Docker Engine; remote Docker contexts are not permitted",
        );
    }

    try {
        await execFileAsync("docker", ["info"], {
            cwd: repositoryRoot,
            timeout: 10_000,
            windowsHide: true,
        });
    } catch (error) {
        throw new Error(
            "Docker Engine is unavailable. Start Docker Desktop with the Linux container engine, then retry; no other database will be used.",
            { cause: error },
        );
    }
}

function timestampId() {
    return new Date().toISOString().replaceAll(/[:.]/g, "-");
}

async function waitForEndpoint(path, { ready = false, timeoutMs = 60_000 } = {}) {
    const url = `http://127.0.0.1:33001${path}`;
    const deadline = Date.now() + timeoutMs;
    let lastStatus = "no response";

    while (Date.now() < deadline) {
        try {
            const response = await globalThis.fetch(url, {
                signal: globalThis.AbortSignal.timeout(2_000),
            });
            lastStatus = `HTTP ${response.status}`;
            if (ready ? response.ok : response.status === 200) return;
        } catch (error) {
            lastStatus = error instanceof Error ? error.message : "request failed";
        }
        await sleep(1_000);
    }

    throw new Error(`Performance app endpoint ${path} did not become available (${lastStatus})`);
}

function createClient() {
    assertSafePerformanceDatabaseUrl(PERFORMANCE_DATABASE_URL);
    return new Client({
        connectionString: PERFORMANCE_DATABASE_URL,
        application_name: "autobusua-performance-runner",
        connectionTimeoutMillis: 3_000,
    });
}

async function prepareDatabase(dataset, anchor) {
    await dockerCompose(["up", "--detach", "--wait", "--wait-timeout", "60", "postgres"]);
    await dockerCompose(["up", "--detach", "--build", "--wait", "--wait-timeout", "180", "app"], {
        ...process.env,
        PERF_NODE_OPTIONS: "",
    });
    await waitForEndpoint("/health");

    const client = createClient();
    try {
        await client.connect();
        const { rows } = await client.query("SELECT current_database() AS database_name");
        if (rows[0]?.database_name !== "autobusua_perf") {
            throw new Error("Connected database is not autobusua_perf; refusing to continue");
        }
        for (const operation of await loadIndexOperations()) {
            const outcome = await applyIndexOperation(client, operation);
            console.info(`Performance index ${operation.name}: ${outcome}`);
        }
        const fixture = await seedPerformanceDatabase(client, { dataset, anchor });
        process.env.PERF_PASSENGER_PHONE = fixture.passengerPhone;
        process.env.PERF_CARRIER_PHONE = fixture.carrierPhone;
        process.env.PERF_PASSENGER_SESSION = fixture.passengerSession;
        process.env.PERF_CARRIER_SESSION = fixture.carrierSession;
        process.env.PERF_TRIP_ID = fixture.workloadTripId;
        process.env.PERF_SHARED_TRIP_ID = fixture.workloadTripId;
        const versionResponse = await globalThis.fetch("http://127.0.0.1:33001/version");
        if (!versionResponse.ok) {
            throw new Error(`Performance app /version returned HTTP ${versionResponse.status}`);
        }
        const version = await versionResponse.json();
        if (version.commit !== process.env.GIT_COMMIT) {
            throw new Error("Performance app /version SHA does not match the built Git commit");
        }
        fixture.buildCommit = version.commit;
        await waitForEndpoint("/health/ready", { ready: true });
        return fixture;
    } finally {
        await client.end();
    }
}

async function reseedDatabase(dataset, anchor) {
    const client = createClient();
    try {
        await client.connect();
        const { rows } = await client.query("SELECT current_database() AS database_name");
        if (rows[0]?.database_name !== "autobusua_perf") {
            throw new Error("Connected database is not autobusua_perf; refusing to reseed");
        }
        return await seedPerformanceDatabase(client, { dataset, anchor });
    } finally {
        await client.end();
    }
}

async function referenceBaseline(baselineId) {
    if (!baselineId) return undefined;
    if (!/^baseline-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(baselineId)) {
        throw new Error("Invalid reference baseline ID");
    }
    const suite = JSON.parse(
        await readFile(resolve(resultsDirectory, `${baselineId}-summary.json`)),
    );
    const original = JSON.parse(
        await readFile(resolve(resultsDirectory, `${baselineId}-browse-repeat-1.json`)),
    );
    if (
        suite.baselineId !== baselineId ||
        original.baselineId !== baselineId ||
        original.fixture?.dataset !== BASELINE_DATASET ||
        original.gitCommit !== process.env.GIT_COMMIT ||
        !Number.isFinite(Date.parse(original.fixture?.anchor))
    ) {
        throw new Error(
            "Reference baseline metadata does not match the current commit and dataset",
        );
    }
    return {
        baselineId,
        anchor: original.fixture.anchor,
        sourceTreeSha256: original.sourceTreeSha256,
    };
}

async function prepareContentionFixture({ lastSeat = false } = {}) {
    const client = createClient();
    try {
        await client.connect();
        const { rows } = await client.query("SELECT current_database() AS database_name");
        if (rows[0]?.database_name !== "autobusua_perf") {
            throw new Error("Connected database is not autobusua_perf; refusing contention setup");
        }
        let fixture = await selectContentionFixture(client);
        if (lastSeat) fixture = await reserveLastSeat(client, fixture);
        process.env.PERF_SHARED_TRIP_ID = fixture.sharedTripId;
        return fixture;
    } finally {
        await client.end();
    }
}

async function saveMetadata(runId, data) {
    const gitCommit = process.env.GIT_COMMIT;
    if (!gitCommit) throw new Error("Performance run is missing its Git commit SHA");

    const metadata = {
        runId,
        generatedAt: new Date().toISOString(),
        gitCommit,
        gitTree: process.env.GIT_TREE,
        sourceTreeSha256: process.env.SOURCE_TREE_SHA256,
        sourceTreeDirty: process.env.SOURCE_TREE_DIRTY === "true",
        sourceTreePaths: JSON.parse(process.env.SOURCE_TREE_PATHS || "[]"),
        nodeVersion: process.version,
        appRuntimeImage: "node:24-bookworm-slim",
        postgresImage: "postgres:17-alpine",
        k6Version: K6_VERSION,
        database: "autobusua_perf at 127.0.0.1:55433",
        ...data,
    };
    await writeFile(
        resolve(resultsDirectory, `${runId}.json`),
        `${JSON.stringify(metadata, null, 2)}\n`,
        "utf8",
    );
    return metadata;
}

async function dockerImageId(reference) {
    const { stdout } = await execFileAsync(
        "docker",
        ["image", "inspect", "--format", "{{.Id}}", reference],
        { cwd: repositoryRoot, windowsHide: true },
    );
    const imageId = stdout.trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) {
        throw new Error(`Docker returned an invalid image ID for ${reference}`);
    }
    return imageId;
}

async function applicationContainerImageId() {
    const { stdout: containerOutput } = await execFileAsync(
        "docker",
        [...composeArgs, "ps", "--quiet", "app"],
        { cwd: repositoryRoot, windowsHide: true },
    );
    const containerId = containerOutput.trim();
    if (!containerId) throw new Error("Unable to locate the performance app container");
    const { stdout } = await execFileAsync(
        "docker",
        ["inspect", "--format", "{{.Image}}", containerId],
        { cwd: repositoryRoot, windowsHide: true },
    );
    const imageId = stdout.trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) {
        throw new Error("Docker returned an invalid performance app image ID");
    }
    return imageId;
}

async function captureRuntimeImageIds() {
    return {
        app: await applicationContainerImageId(),
        appBase: await dockerImageId("node:24-bookworm-slim"),
        postgres: await dockerImageId("postgres:17-alpine"),
        k6: await dockerImageId("grafana/k6:0.55.0"),
    };
}

async function captureDatabaseServerVersion() {
    const client = createClient();
    try {
        await client.connect();
        const { rows } = await client.query(
            "SELECT current_database() AS database_name, current_setting('server_version') AS server_version",
        );
        if (rows[0]?.database_name !== "autobusua_perf" || !rows[0]?.server_version) {
            throw new Error("Unable to verify the local performance PostgreSQL version");
        }
        return rows[0].server_version;
    } finally {
        await client.end();
    }
}

function fixtureMetadata(fixture) {
    const metadata = { ...fixture };
    delete metadata.passengerSession;
    delete metadata.carrierSession;
    return metadata;
}

async function runK6(script, resultName, options = {}) {
    const environment = {
        ...process.env,
        PERF_VUS: String(options.vus ?? 10),
        PERF_DURATION: options.duration ?? "3m",
        PERF_RATE_PER_MINUTE: String(
            options.ratePerMinute ?? PROFILE_RATE_PER_MINUTE[script] ?? 60,
        ),
        PERF_PREALLOCATED_VUS: String(options.preAllocatedVUs ?? 1),
        PERF_MAX_VUS: String(options.maxVUs ?? 2),
        PERF_RUN_ID: resultName,
    };
    const containerName = `${projectName}-k6-${resultName}`;
    const containerSummaryPath = `/tmp/${resultName}.json`;
    const hostSummaryPath = resolve(resultsDirectory, `${resultName}.json`);
    const rawSamplesName = `${resultName}-samples.json.gz`;
    await resetPerformanceMetrics();
    const start = Date.now();
    let runError;
    try {
        options.signal?.throwIfAborted();
        await dockerCompose(
            [
                "run",
                "--name",
                containerName,
                "--no-deps",
                "k6",
                "run",
                "--quiet",
                "--summary-export",
                containerSummaryPath,
                ...(options.rawSamples ? ["--out", `json=/tmp/${rawSamplesName}`] : []),
                `/scripts/${script}.js`,
            ],
            environment,
            options.signal,
        );
    } catch (error) {
        runError = error;
    }

    let copyError;
    try {
        await execFileAsync(
            "docker",
            ["cp", `${containerName}:${containerSummaryPath}`, hostSummaryPath],
            { cwd: repositoryRoot, windowsHide: true },
        );
    } catch (error) {
        copyError = error;
    }

    let rawSamplesError;
    if (options.rawSamples && !runError) {
        try {
            await execFileAsync(
                "docker",
                [
                    "cp",
                    `${containerName}:/tmp/${rawSamplesName}`,
                    resolve(resultsDirectory, rawSamplesName),
                ],
                { cwd: repositoryRoot, windowsHide: true },
            );
        } catch (error) {
            rawSamplesError = error;
        }
    }

    let removeError;
    try {
        await execFileAsync("docker", ["rm", "--force", containerName], {
            cwd: repositoryRoot,
            windowsHide: true,
        });
    } catch (error) {
        removeError = error;
    }

    if (copyError) {
        const runMessage =
            runError instanceof Error ? `; k6 command also failed: ${runError.message}` : "";
        throw new Error(`Unable to copy the k6 summary from its container${runMessage}`, {
            cause: copyError,
        });
    }
    if (runError) throw runError;
    if (rawSamplesError) {
        throw new Error("Unable to copy the k6 raw samples from its container", {
            cause: rawSamplesError,
        });
    }
    if (removeError) {
        throw new Error("Unable to remove the completed k6 container", { cause: removeError });
    }

    const summary = JSON.parse(await readFile(hostSummaryPath, "utf8"));
    if (!summary || typeof summary.metrics !== "object") {
        throw new Error(`k6 summary at ${hostSummaryPath} is missing its metrics`);
    }
    const databaseMetrics = await captureDatabaseMetrics(resultName);
    if (summary.metrics.checks?.value !== 1 || summary.metrics.http_req_failed?.value !== 0) {
        throw new Error(`k6 summary at ${hostSummaryPath} has failed checks or HTTP requests`);
    }
    if ((summary.metrics.dropped_iterations?.count ?? 0) > 0) {
        throw new Error(`k6 summary at ${hostSummaryPath} has dropped iterations`);
    }
    if (databaseMetrics.databaseFailures > 0) {
        throw new Error(`Performance run ${resultName} recorded database failures`);
    }
    return {
        resultPath: `performance/results/${resultName}.json`,
        rawSamples: options.rawSamples ? `performance/results/${rawSamplesName}` : undefined,
        elapsedMs: Date.now() - start,
        droppedIterations: summary.metrics.dropped_iterations?.count ?? 0,
        ...databaseMetrics,
    };
}

async function captureDatabaseMetrics(runId) {
    const response = await globalThis.fetch("http://127.0.0.1:33001/performance/metrics", {
        signal: globalThis.AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
        throw new Error(`Performance DB metrics endpoint returned HTTP ${response.status}`);
    }

    const metrics = await response.json();
    const sqlQuerySamples = metrics?.sql?.total?.samples;
    const poolAcquireSamples = metrics?.poolAcquire?.total?.samples;
    const queryFailures = metrics?.failures?.queries;
    const connectionFailures = metrics?.failures?.connections;
    if (
        !Number.isInteger(sqlQuerySamples) ||
        sqlQuerySamples === 0 ||
        !Number.isInteger(poolAcquireSamples) ||
        poolAcquireSamples === 0 ||
        !Number.isInteger(queryFailures) ||
        queryFailures < 0 ||
        !Number.isInteger(connectionFailures) ||
        connectionFailures < 0
    ) {
        throw new Error(`Performance run ${runId} has missing or invalid database metrics`);
    }

    const outputPath = resolve(resultsDirectory, `${runId}-database-metrics.json`);
    await writeFile(outputPath, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
    return {
        databaseMetrics: `performance/results/${runId}-database-metrics.json`,
        sqlQuerySamples,
        poolAcquireSamples,
        databaseFailures: queryFailures + connectionFailures,
    };
}

async function resetPerformanceMetrics() {
    const response = await globalThis.fetch("http://127.0.0.1:33001/performance/metrics/reset", {
        method: "POST",
        signal: globalThis.AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
        throw new Error(`Performance DB metrics reset returned HTTP ${response.status}`);
    }
}

async function collectContainerStats(runPromise, statsPath, control) {
    let stop = false;
    let sampleError;
    const consecutiveHighCpu = new Map();
    await writeFile(statsPath, "timestamp,container,cpu_percent,memory_usage\n", "utf8");
    const statsLoop = (async () => {
        while (!stop) {
            try {
                const listRunningContainerIds = async () => {
                    const { stdout } = await execFileAsync(
                        "docker",
                        [
                            "ps",
                            "--filter",
                            `label=com.docker.compose.project=${projectName}`,
                            "--format",
                            '{{.ID}}\t{{.Label "com.docker.compose.service"}}',
                        ],
                        { cwd: repositoryRoot, timeout: 15_000, windowsHide: true },
                    );
                    return stdout
                        .trim()
                        .split(/\r?\n/)
                        .map((line) => line.split("\t"))
                        .filter(([, service]) => ["app", "postgres", "k6"].includes(service))
                        .map(([containerId]) => containerId)
                        .filter(Boolean);
                };
                const readStats = (containerIds) =>
                    execFileAsync(
                        "docker",
                        [
                            "stats",
                            "--no-stream",
                            "--format",
                            "{{.Name}},{{.CPUPerc}},{{.MemUsage}}",
                            ...containerIds,
                        ],
                        { cwd: repositoryRoot, timeout: 15_000, windowsHide: true },
                    );
                let containerIds = await listRunningContainerIds();
                if (containerIds.length === 0) {
                    throw new Error("No performance containers are running for CPU/RAM sampling");
                }
                let statsOutput;
                try {
                    statsOutput = await readStats(containerIds);
                } catch (error) {
                    const refreshedContainerIds = await listRunningContainerIds();
                    if (
                        refreshedContainerIds.length === 0 ||
                        (refreshedContainerIds.length === containerIds.length &&
                            refreshedContainerIds.every((id) => containerIds.includes(id)))
                    ) {
                        throw new Error(
                            `Docker stats failed for active performance containers: ${error.message}`,
                            { cause: error },
                        );
                    }
                    containerIds = refreshedContainerIds;
                    statsOutput = await readStats(containerIds);
                }
                const timestamp = new Date().toISOString();
                if (control) checkResourceSamples(statsOutput.stdout, consecutiveHighCpu);
                const sample = `${statsOutput.stdout
                    .trim()
                    .split(/\r?\n/)
                    .map((line) => `${timestamp},${line}`)
                    .join("\n")}\n`;
                await writeFile(statsPath, sample, { flag: "a" });
            } catch (error) {
                sampleError = error;
                if (control && !stop) {
                    console.error(`Stopping performance run: ${error.message}`);
                    try {
                        await execFileAsync(
                            "docker",
                            ["stop", "--time", "2", control.containerName],
                            {
                                cwd: repositoryRoot,
                                timeout: 10_000,
                                windowsHide: true,
                            },
                        );
                    } catch (stopError) {
                        console.error(`Unable to stop k6 container directly: ${stopError.message}`);
                    } finally {
                        control.controller.abort();
                    }
                }
                break;
            }
            await sleep(1_000);
        }
    })();

    try {
        const result = await runPromise;
        stop = true;
        await statsLoop;
        if (sampleError) {
            throw new Error(`Unable to capture Docker CPU/RAM statistics: ${sampleError.message}`, {
                cause: sampleError,
            });
        }
        return result;
    } catch (error) {
        stop = true;
        await statsLoop;
        if (sampleError) {
            throw new Error(
                `Performance resource monitor stopped the run: ${sampleError.message}`,
                {
                    cause: error,
                },
            );
        }
        throw error;
    }
}

function monitoredK6(script, resultName, options, statsPath) {
    const controller = new globalThis.AbortController();
    return collectContainerStats(
        runK6(script, resultName, { ...options, signal: controller.signal }),
        statsPath,
        { controller, containerName: `${projectName}-k6-${resultName}` },
    );
}

async function restartPerformanceApp() {
    await dockerCompose(
        ["up", "--detach", "--force-recreate", "--wait", "--wait-timeout", "180", "app"],
        { ...process.env, PERF_NODE_OPTIONS: "" },
    );
    await waitForEndpoint("/health/ready", { ready: true });
}

async function collectPostgresLockWaits(runTask, outputPath) {
    const client = createClient();
    await client.connect();
    try {
        const { rows: databaseRows } = await client.query(
            "SELECT current_database() AS database_name",
        );
        if (databaseRows[0]?.database_name !== "autobusua_perf") {
            throw new Error("Connected database is not autobusua_perf; refusing lock sampling");
        }

        let stop = false;
        let sampleError;
        let sampleCount = 0;
        let waitingSampleCount = 0;
        let waiterObservations = 0;
        const csvRows = ["timestamp,waiting_backends,wait_event_type,wait_event"];
        const sampler = (async () => {
            while (!stop) {
                try {
                    const { rows } = await client.query(
                        `SELECT wait_event_type, wait_event, count(*)::integer AS waiting_backends
                         FROM pg_stat_activity
                         WHERE datname = current_database()
                           AND pid <> pg_backend_pid()
                           AND wait_event_type = 'Lock'
                         GROUP BY wait_event_type, wait_event
                         ORDER BY wait_event_type, wait_event`,
                    );
                    const timestamp = new Date().toISOString();
                    const waiting = rows.reduce((total, row) => total + row.waiting_backends, 0);
                    sampleCount += 1;
                    waiterObservations += waiting;
                    if (waiting > 0) waitingSampleCount += 1;
                    if (rows.length === 0) {
                        csvRows.push(`${timestamp},0,,`);
                    } else {
                        for (const row of rows) {
                            csvRows.push(
                                `${timestamp},${row.waiting_backends},${row.wait_event_type},${row.wait_event}`,
                            );
                        }
                    }
                } catch (error) {
                    sampleError = error;
                    break;
                }
                await sleep(100);
            }
        })();

        try {
            const result = await runTask();
            stop = true;
            await sampler;
            if (sampleError) {
                throw new Error("Unable to capture PostgreSQL lock-wait samples", {
                    cause: sampleError,
                });
            }
            await writeFile(outputPath, `${csvRows.join("\n")}\n`, "utf8");
            return {
                ...result,
                lockWaitSamples: sampleCount,
                lockWaitSamplesWithWaiters: waitingSampleCount,
                lockWaiterObservations: waiterObservations,
            };
        } catch (error) {
            stop = true;
            await sampler;
            throw error;
        }
    } finally {
        await client.end();
    }
}

async function runSmoke() {
    const runId = `smoke-${timestampId()}`;
    let dockerAvailable = false;
    try {
        await assertDockerAvailable();
        dockerAvailable = true;
        await mkdir(resultsDirectory, { recursive: true });
        const fixture = await prepareDatabase("smoke");
        await restartPerformanceApp();
        const result = await runK6("smoke", `${runId}-summary`, { vus: 1, duration: "1s" });
        await saveMetadata(runId, {
            mode: "smoke",
            fixture: fixtureMetadata(fixture),
            k6Summary: result.resultPath,
            databaseMetrics: result.databaseMetrics,
            sqlQuerySamples: result.sqlQuerySamples,
            poolAcquireSamples: result.poolAcquireSamples,
            databaseFailures: result.databaseFailures,
            elapsedMs: result.elapsedMs,
            result: "passed",
        });
        console.info(`Performance smoke passed. Results: performance/results/${runId}.json`);
    } finally {
        if (dockerAvailable) await dockerCompose(["stop", "app", "postgres"]);
    }
}

async function runPilotLoad() {
    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });
    try {
        const fixture = await prepareDatabase("pilot");
        await restartPerformanceApp();
        const runId = `load-pilot-browse-1vu-15s-${timestampId()}`;
        const statsFile = resolve(resultsDirectory, `${runId}-docker-stats.csv`);
        const result = await monitoredK6(
            "browse",
            `${runId}-summary`,
            {
                duration: "15s",
                ratePerMinute: 60,
                rawSamples: true,
            },
            statsFile,
        );
        await saveMetadata(runId, {
            mode: "pilot-load",
            profile: "browse",
            ratePerMinute: 60,
            targetRequestsPerSecond: 1,
            duration: "15s",
            fixture: fixtureMetadata(fixture),
            k6Summary: result.resultPath,
            rawSamples: result.rawSamples,
            droppedIterations: result.droppedIterations,
            databaseMetrics: result.databaseMetrics,
            sqlQuerySamples: result.sqlQuerySamples,
            poolAcquireSamples: result.poolAcquireSamples,
            databaseFailures: result.databaseFailures,
            dockerStats: `performance/results/${runId}-docker-stats.csv`,
            elapsedMs: result.elapsedMs,
        });
        if (result.droppedIterations > 0) {
            throw new Error(`Pilot load dropped ${result.droppedIterations} iterations`);
        }
        console.info(`Performance pilot passed. Results: performance/results/${runId}.json`);
    } finally {
        await dockerCompose(["stop", "app", "postgres"]);
    }
}

async function runCalibration(stage = "standard") {
    if (!["standard", "large-rates", "large-20"].includes(stage)) {
        throw new Error("Calibration stage must be standard, large-rates, or large-20");
    }
    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });

    const calibrationId = `calibration-${timestampId()}`;
    const suitePath = resolve(resultsDirectory, `${calibrationId}-summary.json`);
    const startedAt = new Date().toISOString();
    const completedRuns = [];
    let suiteStatus = "running";
    let suiteError;
    let fixture;
    let currentDataset = stage === "standard" ? "pilot" : "large";

    const persistSuite = () =>
        writeFile(
            suitePath,
            `${JSON.stringify(
                {
                    calibrationId,
                    stage,
                    status: suiteStatus,
                    startedAt,
                    completedAt: suiteStatus === "running" ? null : new Date().toISOString(),
                    error: suiteError,
                    plannedRunCount: stage === "standard" ? 8 : stage === "large-rates" ? 3 : 1,
                    completedRunCount: completedRuns.length,
                    runs: completedRuns,
                },
                null,
                2,
            )}\n`,
            "utf8",
        );

    try {
        fixture = await prepareDatabase(currentDataset);
        await restartPerformanceApp();
        await persistSuite();

        const runCase = async ({
            label,
            profile,
            dataset = "pilot",
            ratePerMinute,
            duration = "30s",
            resetBefore = false,
        }) => {
            if (resetBefore || dataset !== currentDataset) {
                fixture = await reseedDatabase(dataset, fixture.anchor);
                currentDataset = dataset;
            }

            const runId = `${calibrationId}-${label}`;
            const statsFile = resolve(resultsDirectory, `${runId}-docker-stats.csv`);
            const result = await collectContainerStats(
                runK6(profile, `${runId}-summary`, {
                    duration,
                    ratePerMinute,
                    preAllocatedVUs: 1,
                    maxVUs: 2,
                }),
                statsFile,
            );
            const httpRequestsPerIteration = profile === "write" ? 2 : 1;
            const metadata = await saveMetadata(runId, {
                mode: "calibration",
                calibrationId,
                scenario: label,
                profile,
                fixture: fixtureMetadata(fixture),
                duration,
                ratePerMinute,
                targetIterationsPerSecond: ratePerMinute / 60,
                targetHttpRequestsPerSecond: (ratePerMinute * httpRequestsPerIteration) / 60,
                preAllocatedVUs: 1,
                maxVUs: 2,
                k6Summary: result.resultPath,
                droppedIterations: result.droppedIterations,
                databaseMetrics: result.databaseMetrics,
                sqlQuerySamples: result.sqlQuerySamples,
                poolAcquireSamples: result.poolAcquireSamples,
                databaseFailures: result.databaseFailures,
                dockerStats: `performance/results/${runId}-docker-stats.csv`,
                elapsedMs: result.elapsedMs,
            });
            completedRuns.push({
                runId,
                scenario: label,
                profile,
                dataset,
                ratePerMinute,
                targetIterationsPerSecond: ratePerMinute / 60,
                targetHttpRequestsPerSecond: (ratePerMinute * httpRequestsPerIteration) / 60,
                droppedIterations: result.droppedIterations,
                k6Summary: metadata.k6Summary,
                databaseMetrics: metadata.databaseMetrics,
                dockerStats: metadata.dockerStats,
                elapsedMs: result.elapsedMs,
            });
            await persistSuite();
            if (result.droppedIterations > 0) {
                throw new Error(
                    `Calibration scenario ${label} dropped ${result.droppedIterations} iterations; stopping before the next stage`,
                );
            }
        };

        if (stage !== "standard") {
            const rates = stage === "large-rates" ? [120, 300, 600] : [1200];
            for (const ratePerMinute of rates) {
                await runCase({
                    label: `browse-large-${ratePerMinute}per-minute`,
                    profile: "browse",
                    dataset: "large",
                    ratePerMinute,
                });
            }
        } else {
            for (const ratePerMinute of [30, 60, 120]) {
                await runCase({
                    label: `browse-pilot-${ratePerMinute}per-minute`,
                    profile: "browse",
                    ratePerMinute,
                });
            }

            await runCase({
                label: "browse-medium-60per-minute",
                profile: "browse",
                dataset: "medium",
                ratePerMinute: 60,
            });
            await runCase({
                label: "browse-large-60per-minute",
                profile: "browse",
                dataset: "large",
                ratePerMinute: 60,
            });
            await runCase({
                label: "protected-pilot-30per-minute",
                profile: "protected",
                ratePerMinute: 30,
                resetBefore: true,
            });
            await runCase({
                label: "auth-pilot-12per-minute",
                profile: "auth",
                ratePerMinute: 12,
                resetBefore: true,
            });
            await runCase({
                label: "write-pilot-6flows-per-minute",
                profile: "write",
                ratePerMinute: 6,
                resetBefore: true,
            });
        }

        suiteStatus = "passed";
    } catch (error) {
        suiteStatus = "failed";
        suiteError = error instanceof Error ? error.message : "Performance calibration failed";
        throw error;
    } finally {
        await persistSuite();
        await dockerCompose(["stop", "app", "postgres"]);
        console.info(
            `Performance calibration ${suiteStatus}. Results: performance/results/${calibrationId}-summary.json`,
        );
    }
}

async function runPreExtractionBaseline() {
    const configuredSeedAnchor = process.env.PERF_SEED_ANCHOR;
    const seedAnchor = configuredSeedAnchor ? new Date(configuredSeedAnchor) : undefined;
    if (configuredSeedAnchor && !Number.isFinite(seedAnchor?.getTime())) {
        throw new Error("PERF_SEED_ANCHOR must be a valid ISO timestamp");
    }

    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });
    await dockerCompose(["pull", "postgres", "k6"]);
    await runProcess("docker", ["pull", "node:24-bookworm-slim"]);

    const baselineId = `pre-extraction-${timestampId()}`;
    const suitePath = resolve(resultsDirectory, `${baselineId}-summary.json`);
    const startedAt = new Date().toISOString();
    const profiles = [
        { name: "browse", profile: "browse", ratePerMinute: 1200, duration: "60s" },
        { name: "protected", profile: "protected", ratePerMinute: 30, duration: "60s" },
        { name: "tickets-read", profile: "tickets-read", ratePerMinute: 120, duration: "60s" },
        { name: "write", profile: "write", ratePerMinute: 6, duration: "60s", reseed: true },
        { name: "auth", profile: "auth", ratePerMinute: 12, duration: "60s", reseed: true },
    ];
    const repeats = 3;
    const warmupDuration = "30s";
    const completedRuns = [];
    let suiteStatus = "running";
    let suiteError;
    let fixture;
    let runtimeImageIds;
    let runtimeVersions;
    const persistSuite = () =>
        writeFile(
            suitePath,
            `${JSON.stringify(
                {
                    baselineId,
                    mode: "pre-extraction",
                    status: suiteStatus,
                    startedAt,
                    completedAt: suiteStatus === "running" ? null : new Date().toISOString(),
                    error: suiteError,
                    dataset: BASELINE_DATASET,
                    seedAnchor: fixture?.anchor ?? null,
                    warmupDuration,
                    repeats,
                    profiles: profiles.map(({ name, profile, ratePerMinute, duration }) => ({
                        name,
                        profile,
                        ratePerMinute,
                        duration,
                    })),
                    runtimeImageIds,
                    runtimeVersions,
                    completedRuns,
                },
                null,
                2,
            )}\n`,
            "utf8",
        );

    try {
        fixture = await prepareDatabase(BASELINE_DATASET, seedAnchor?.toISOString());
        runtimeImageIds = await captureRuntimeImageIds();
        runtimeVersions = {
            hostNode: process.version,
            postgres: await captureDatabaseServerVersion(),
            k6: K6_VERSION,
        };
        await persistSuite();

        for (const profile of profiles) {
            for (let repeat = 1; repeat <= repeats; repeat += 1) {
                if (profile.reseed) {
                    fixture = await reseedDatabase(BASELINE_DATASET, fixture.anchor);
                }
                await restartPerformanceApp();

                const warmupId = `${baselineId}-${profile.name}-repeat-${repeat}-warmup`;
                const warmupStatsFile = resolve(resultsDirectory, `${warmupId}-docker-stats.csv`);
                const warmupResult = await monitoredK6(
                    profile.profile,
                    `${warmupId}-summary`,
                    {
                        duration: warmupDuration,
                        ratePerMinute: profile.ratePerMinute,
                        preAllocatedVUs: 1,
                        maxVUs: 2,
                    },
                    warmupStatsFile,
                );
                if (warmupResult.droppedIterations > 0) {
                    throw new Error(
                        `Pre-extraction warm-up ${profile.name} dropped ${warmupResult.droppedIterations} iterations`,
                    );
                }
                if (profile.reseed) {
                    fixture = await reseedDatabase(BASELINE_DATASET, fixture.anchor);
                }

                const runId = `${baselineId}-${profile.name}-repeat-${repeat}`;
                const statsFile = resolve(resultsDirectory, `${runId}-docker-stats.csv`);
                const measuredResult = await monitoredK6(
                    profile.profile,
                    `${runId}-summary`,
                    {
                        duration: profile.duration,
                        ratePerMinute: profile.ratePerMinute,
                        preAllocatedVUs: 1,
                        maxVUs: 2,
                        rawSamples: true,
                    },
                    statsFile,
                );
                if (measuredResult.droppedIterations > 0) {
                    throw new Error(
                        `Pre-extraction profile ${profile.name} dropped ${measuredResult.droppedIterations} iterations`,
                    );
                }
                if (measuredResult.databaseFailures > 0) {
                    throw new Error(
                        `Pre-extraction profile ${profile.name} had ${measuredResult.databaseFailures} database failures`,
                    );
                }

                const metadata = await saveMetadata(runId, {
                    mode: "pre-extraction",
                    baselineId,
                    profile: profile.profile,
                    repeat,
                    duration: profile.duration,
                    warmupDuration,
                    ratePerMinute: profile.ratePerMinute,
                    targetIterationsPerSecond: profile.ratePerMinute / 60,
                    targetHttpRequestsPerSecond:
                        (profile.ratePerMinute * (profile.profile === "write" ? 2 : 1)) / 60,
                    preAllocatedVUs: 1,
                    maxVUs: 2,
                    fixture: fixtureMetadata(fixture),
                    runtimeImageIds,
                    runtimeVersions,
                    k6Summary: measuredResult.resultPath,
                    rawSamples: measuredResult.rawSamples,
                    databaseMetrics: measuredResult.databaseMetrics,
                    sqlQuerySamples: measuredResult.sqlQuerySamples,
                    poolAcquireSamples: measuredResult.poolAcquireSamples,
                    databaseFailures: measuredResult.databaseFailures,
                    droppedIterations: measuredResult.droppedIterations,
                    dockerStats: `performance/results/${runId}-docker-stats.csv`,
                    elapsedMs: measuredResult.elapsedMs,
                });
                completedRuns.push({
                    runId,
                    profile: profile.profile,
                    repeat,
                    duration: profile.duration,
                    ratePerMinute: profile.ratePerMinute,
                    k6Summary: metadata.k6Summary,
                    rawSamples: metadata.rawSamples,
                    databaseMetrics: metadata.databaseMetrics,
                    dockerStats: metadata.dockerStats,
                    droppedIterations: metadata.droppedIterations,
                    elapsedMs: metadata.elapsedMs,
                });
                await persistSuite();
            }
        }

        suiteStatus = "passed";
    } catch (error) {
        suiteStatus = "failed";
        suiteError = error instanceof Error ? error.message : "Pre-extraction baseline failed";
        throw error;
    } finally {
        await persistSuite();
        await dockerCompose(["stop", "app", "postgres"]);
        console.info(
            `Pre-extraction baseline ${suiteStatus}: performance/results/${baselineId}-summary.json`,
        );
    }
}

async function runFullLoad() {
    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });
    const baselineId = `baseline-${timestampId()}`;
    const suitePath = resolve(resultsDirectory, `${baselineId}-summary.json`);
    const completedRuns = [];
    const startedAt = new Date().toISOString();
    let status = "running";
    let failure;
    const persistSuite = () =>
        writeFile(
            suitePath,
            `${JSON.stringify(
                {
                    baselineId,
                    status,
                    startedAt,
                    completedAt: status === "running" ? null : new Date().toISOString(),
                    error: failure,
                    dataset: BASELINE_DATASET,
                    completedRuns,
                },
                null,
                2,
            )}\n`,
            "utf8",
        );
    try {
        await persistSuite();
        const fixture = await prepareDatabase(BASELINE_DATASET);
        for (const profile of PROFILES) {
            for (let repeat = 1; repeat <= 3; repeat += 1) {
                if (DATA_MUTATING_PROFILES.has(profile)) {
                    await reseedDatabase(BASELINE_DATASET, fixture.anchor);
                }
                await restartPerformanceApp();
                const warmupId = `${baselineId}-${profile}-repeat-${repeat}-warmup`;
                const warmupStatsFile = resolve(resultsDirectory, `${warmupId}-docker-stats.csv`);
                const warmupResult = await monitoredK6(
                    profile,
                    `${warmupId}-summary`,
                    { ratePerMinute: PROFILE_RATE_PER_MINUTE[profile], duration: "60s" },
                    warmupStatsFile,
                );
                await saveMetadata(warmupId, {
                    mode: "warmup",
                    baselineId,
                    profile,
                    repeat,
                    duration: "60s",
                    ratePerMinute: PROFILE_RATE_PER_MINUTE[profile],
                    preAllocatedVUs: 1,
                    maxVUs: 2,
                    fixture: fixtureMetadata(fixture),
                    k6Summary: warmupResult.resultPath,
                    databaseMetrics: warmupResult.databaseMetrics,
                    databaseFailures: warmupResult.databaseFailures,
                    droppedIterations: warmupResult.droppedIterations,
                    dockerStats: `performance/results/${warmupId}-docker-stats.csv`,
                    elapsedMs: warmupResult.elapsedMs,
                });
                if (DATA_MUTATING_PROFILES.has(profile)) {
                    await reseedDatabase(BASELINE_DATASET, fixture.anchor);
                }
                const runId = `${baselineId}-${profile}-repeat-${repeat}`;
                const statsFile = resolve(resultsDirectory, `${runId}-docker-stats.csv`);
                const duration = profile === "browse" ? "6m" : "3m";
                const measuredResult = await monitoredK6(
                    profile,
                    `${runId}-summary`,
                    {
                        duration,
                        ratePerMinute: PROFILE_RATE_PER_MINUTE[profile],
                        preAllocatedVUs: 1,
                        maxVUs: 2,
                        rawSamples: true,
                    },
                    statsFile,
                );
                await saveMetadata(runId, {
                    mode: "load",
                    baselineId,
                    profile,
                    repeat,
                    duration,
                    ratePerMinute: PROFILE_RATE_PER_MINUTE[profile],
                    preAllocatedVUs: 1,
                    maxVUs: 2,
                    targetIterationsPerSecond: PROFILE_RATE_PER_MINUTE[profile] / 60,
                    targetHttpRequestsPerSecond:
                        (PROFILE_RATE_PER_MINUTE[profile] * (profile === "write" ? 2 : 1)) / 60,
                    fixture: fixtureMetadata(fixture),
                    k6Summary: measuredResult.resultPath,
                    rawSamples: measuredResult.rawSamples,
                    databaseMetrics: measuredResult.databaseMetrics,
                    sqlQuerySamples: measuredResult.sqlQuerySamples,
                    poolAcquireSamples: measuredResult.poolAcquireSamples,
                    databaseFailures: measuredResult.databaseFailures,
                    droppedIterations: measuredResult.droppedIterations,
                    dockerStats: `performance/results/${runId}-docker-stats.csv`,
                    elapsedMs: measuredResult.elapsedMs,
                });
                completedRuns.push(runId);
                await persistSuite();
            }
        }

        await reseedDatabase(BASELINE_DATASET, fixture.anchor);
        for (const ratePerMinute of [30, 60, 120]) {
            await restartPerformanceApp();
            const runId = `${baselineId}-browse-step-${ratePerMinute}per-minute`;
            const statsFile = resolve(resultsDirectory, `${runId}-docker-stats.csv`);
            const measuredResult = await monitoredK6(
                "step",
                `${runId}-summary`,
                {
                    duration: "60s",
                    preAllocatedVUs: 1,
                    maxVUs: 2,
                    ratePerMinute,
                    rawSamples: true,
                },
                statsFile,
            );
            await saveMetadata(runId, {
                mode: "bounded-rate-load",
                baselineId,
                profile: "browse",
                ratePerMinute,
                targetRequestsPerSecond: ratePerMinute / 60,
                duration: "60s",
                preAllocatedVUs: 1,
                maxVUs: 2,
                fixture: fixtureMetadata(fixture),
                k6Summary: measuredResult.resultPath,
                rawSamples: measuredResult.rawSamples,
                droppedIterations: measuredResult.droppedIterations,
                databaseMetrics: measuredResult.databaseMetrics,
                sqlQuerySamples: measuredResult.sqlQuerySamples,
                poolAcquireSamples: measuredResult.poolAcquireSamples,
                databaseFailures: measuredResult.databaseFailures,
                dockerStats: `performance/results/${runId}-docker-stats.csv`,
                elapsedMs: measuredResult.elapsedMs,
            });
            completedRuns.push(runId);
            await persistSuite();
        }

        await reseedDatabase(BASELINE_DATASET, fixture.anchor);
        const contentionRunId = `${baselineId}-shared-trip-contention`;
        await runSharedContention(contentionRunId, fixture, { baselineId });
        completedRuns.push(contentionRunId);
        status = "passed";
    } catch (error) {
        status = "failed";
        failure = error instanceof Error ? error.message : "Performance baseline failed";
        throw error;
    } finally {
        try {
            await persistSuite();
        } finally {
            await dockerCompose(["stop", "app", "postgres"]);
        }
    }
}

async function runSharedContention(runId, fixture, reference) {
    const contentionFixture = await prepareContentionFixture();
    await restartPerformanceApp();
    const statsFile = resolve(resultsDirectory, `${runId}-docker-stats.csv`);
    const lockWaitFile = resolve(resultsDirectory, `${runId}-lock-waits.csv`);
    const result = await collectPostgresLockWaits(
        () =>
            monitoredK6(
                "contention",
                `${runId}-summary`,
                {
                    preAllocatedVUs: 5,
                    maxVUs: 5,
                    ratePerMinute: 300,
                    duration: "60s",
                    rawSamples: true,
                },
                statsFile,
            ),
        lockWaitFile,
    );
    await saveMetadata(runId, {
        mode: "shared-trip-contention",
        ...reference,
        profile: "write",
        preAllocatedVUs: 5,
        maxVUs: 5,
        ratePerMinute: 300,
        targetFlowsPerSecond: 5,
        targetHttpRequestsPerSecond: 10,
        duration: "60s",
        fixture: fixtureMetadata(fixture),
        contentionFixture,
        k6Summary: result.resultPath,
        rawSamples: result.rawSamples,
        databaseMetrics: result.databaseMetrics,
        sqlQuerySamples: result.sqlQuerySamples,
        poolAcquireSamples: result.poolAcquireSamples,
        databaseFailures: result.databaseFailures,
        droppedIterations: result.droppedIterations,
        dockerStats: `performance/results/${runId}-docker-stats.csv`,
        postgresLockWaits: `performance/results/${runId}-lock-waits.csv`,
        lockWaitSamples: result.lockWaitSamples,
        lockWaitSamplesWithWaiters: result.lockWaitSamplesWithWaiters,
        lockWaiterObservations: result.lockWaiterObservations,
        elapsedMs: result.elapsedMs,
    });
    console.info(`Contention results: performance/results/${runId}.json`);
}

async function runContention(baselineId) {
    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });
    const reference = await referenceBaseline(baselineId);
    try {
        const fixture = await prepareDatabase(BASELINE_DATASET, reference?.anchor);
        await runSharedContention(`contention-${timestampId()}`, fixture, {
            referenceBaseline: reference,
        });
    } finally {
        await dockerCompose(["stop", "app", "postgres"]);
    }
}

async function runLastSeatContention(baselineId) {
    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });
    const reference = await referenceBaseline(baselineId);
    try {
        const fixture = await prepareDatabase(BASELINE_DATASET, reference?.anchor);
        const contentionFixture = await prepareContentionFixture({ lastSeat: true });
        await restartPerformanceApp();
        const runId = `last-seat-contention-${timestampId()}`;
        const statsFile = resolve(resultsDirectory, `${runId}-docker-stats.csv`);
        const lockWaitFile = resolve(resultsDirectory, `${runId}-lock-waits.csv`);
        const result = await collectPostgresLockWaits(
            () =>
                monitoredK6(
                    "last-seat",
                    `${runId}-summary`,
                    {
                        preAllocatedVUs: 1,
                        maxVUs: 1,
                        ratePerMinute: 60,
                        duration: "60s",
                        rawSamples: true,
                    },
                    statsFile,
                ),
            lockWaitFile,
        );
        const summary = JSON.parse(
            await readFile(resolve(repositoryRoot, result.resultPath), "utf8"),
        );
        const iterations = summary.metrics.iterations?.count;
        if (!Number.isInteger(iterations) || iterations < 1) {
            throw new Error("Last-seat k6 summary has no completed batches");
        }
        const overlap = await analyzePurchaseOverlap(
            resolve(repositoryRoot, result.rawSamples),
            iterations,
        );
        const client = createClient();
        let finalState;
        try {
            await client.connect();
            const { rows } = await client.query("SELECT current_database() AS database_name");
            if (rows[0]?.database_name !== "autobusua_perf") {
                throw new Error("Connected database is not autobusua_perf; refusing verification");
            }
            finalState = await verifyLastSeat(client, contentionFixture);
        } finally {
            await client.end();
        }
        await saveMetadata(runId, {
            mode: "last-seat-contention",
            referenceBaseline: reference,
            fixture: fixtureMetadata(fixture),
            contentionFixture,
            finalState,
            duration: "60s",
            batchesPerSecond: 1,
            concurrentPurchaseRequestsPerBatch: 5,
            preAllocatedVUs: 1,
            maxVUs: 1,
            iterations,
            overlap,
            k6Summary: result.resultPath,
            rawSamples: result.rawSamples,
            databaseMetrics: result.databaseMetrics,
            databaseFailures: result.databaseFailures,
            droppedIterations: result.droppedIterations,
            dockerStats: `performance/results/${runId}-docker-stats.csv`,
            postgresLockWaits: `performance/results/${runId}-lock-waits.csv`,
            lockWaitSamples: result.lockWaitSamples,
            lockWaitSamplesWithWaiters: result.lockWaitSamplesWithWaiters,
            lockWaiterObservations: result.lockWaiterObservations,
            elapsedMs: result.elapsedMs,
        });
        console.info(`Last-seat contention results: performance/results/${runId}.json`);
    } finally {
        await dockerCompose(["stop", "app", "postgres"]);
    }
}

async function runExplain(baselineId) {
    if (!baselineId) throw new Error("EXPLAIN requires a reference baseline ID");
    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });
    const reference = await referenceBaseline(baselineId);
    try {
        const fixture = await prepareDatabase(BASELINE_DATASET, reference.anchor);
        const client = createClient();
        let results;
        try {
            await client.connect();
            results = await collectExplainPlans(client);
        } finally {
            await client.end();
        }
        const runId = `explain-${timestampId()}`;
        await saveMetadata(runId, {
            mode: "explain",
            referenceBaseline: reference,
            fixture: fixtureMetadata(fixture),
            ...results,
        });
        console.info(`EXPLAIN results: performance/results/${runId}.json`);
    } finally {
        await dockerCompose(["stop", "app", "postgres"]);
    }
}

async function comparisonFixtures() {
    const client = createClient();
    try {
        await client.connect();
        const { rows } = await client.query("SELECT current_database() AS database_name");
        if (rows[0]?.database_name !== "autobusua_perf") throw new Error("Unsafe database");
        return await selectComparisonTrips(client);
    } finally {
        await client.end();
    }
}

async function verifyComparisonFixtures(fixtures) {
    const client = createClient();
    try {
        await client.connect();
        const { rows } = await client.query("SELECT current_database() AS database_name");
        if (rows[0]?.database_name !== "autobusua_perf") throw new Error("Unsafe database");
        return await Promise.all(fixtures.map((fixture) => verifyLastSeat(client, fixture)));
    } finally {
        await client.end();
    }
}

async function readAuthTimings() {
    const { stdout: id } = await execFileAsync("docker", [...composeArgs, "ps", "--quiet", "app"]);
    if (!id.trim()) throw new Error("Cannot locate app container for auth timings");
    const { stdout, stderr } = await execFileAsync("docker", ["logs", id.trim()], {
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
    });
    const timings = [];
    for (const line of `${stdout}\n${stderr}`.split(/\r?\n/)) {
        if (!line.includes('"performance.auth.verify"')) continue;
        const start = line.indexOf("{");
        if (start < 0) throw new Error("Malformed auth timing log");
        const end = line.lastIndexOf("}");
        if (end < start) throw new Error("Malformed auth timing log");
        const record = JSON.parse(line.slice(start, end + 1));
        if (record.message !== "performance.auth.verify" || !Number.isFinite(record.durationMs)) {
            throw new Error("Invalid auth timing record");
        }
        timings.push(record.durationMs);
    }
    return timings;
}

async function runInvestigation(baselineId) {
    if (!baselineId) throw new Error("Investigation requires a baseline ID");
    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });
    const reference = await referenceBaseline(baselineId);
    const suiteId = `investigation-${timestampId()}`;
    const completedRuns = [];
    let status = "running";
    let errorMessage;
    const persist = () =>
        writeFile(
            resolve(resultsDirectory, `${suiteId}-suite.json`),
            `${JSON.stringify({ suiteId, status, reference, completedRuns, error: errorMessage }, null, 2)}\n`,
        );
    try {
        await persist();
        const fixture = await prepareDatabase(BASELINE_DATASET, reference.anchor);
        process.env.PERF_AUTH_VERIFY_TIMING = "true";
        for (let repeat = 1; repeat <= 3; repeat += 1) {
            await reseedDatabase(BASELINE_DATASET, reference.anchor);
            await restartPerformanceApp();
            const runId = `${suiteId}-auth-${repeat}`;
            const warmup = await monitoredK6(
                "auth",
                `${runId}-warmup`,
                {
                    ratePerMinute: 60,
                    duration: "30s",
                },
                resolve(resultsDirectory, `${runId}-warmup-stats.csv`),
            );
            const prior = await readAuthTimings();
            await reseedDatabase(BASELINE_DATASET, reference.anchor);
            const result = await monitoredK6(
                "auth",
                `${runId}-summary`,
                {
                    ratePerMinute: 60,
                    duration: "3m",
                    rawSamples: true,
                },
                resolve(resultsDirectory, `${runId}-stats.csv`),
            );
            const timings = (await readAuthTimings()).slice(prior.length);
            const summary = JSON.parse(
                await readFile(resolve(repositoryRoot, result.resultPath), "utf8"),
            );
            if (timings.length !== summary.metrics.http_reqs.count) {
                throw new Error(
                    `Auth timing count mismatch: ${timings.length} vs ${summary.metrics.http_reqs.count}`,
                );
            }
            const timingFile = `performance/results/${runId}-verify.json`;
            await writeFile(resolve(repositoryRoot, timingFile), `${JSON.stringify(timings)}\n`);
            await saveMetadata(runId, {
                mode: "auth-investigation",
                referenceBaseline: reference,
                fixture: fixtureMetadata(fixture),
                repeat,
                warmup: warmup.resultPath,
                duration: "3m",
                ratePerMinute: 60,
                authVerifyTimings: timingFile,
                dockerStats: `performance/results/${runId}-stats.csv`,
                ...result,
            });
            completedRuns.push(runId);
            await persist();
        }
        process.env.PERF_AUTH_VERIFY_TIMING = "false";
        for (let repeat = 1; repeat <= 3; repeat += 1) {
            for (const mode of ["shared", "separate"]) {
                await reseedDatabase(BASELINE_DATASET, reference.anchor);
                const trips = await comparisonFixtures();
                process.env.PERF_COMPARE_TRIP_IDS = trips
                    .map((trip) => trip.sharedTripId)
                    .join(",");
                process.env.PERF_COMPARE_MODE = mode;
                await restartPerformanceApp();
                const runId = `${suiteId}-bookings-${mode}-${repeat}`;
                const warmup = await monitoredK6(
                    "booking-comparison",
                    `${runId}-warmup`,
                    {
                        ratePerMinute: 60,
                        duration: "30s",
                        preAllocatedVUs: 1,
                        maxVUs: 1,
                    },
                    resolve(resultsDirectory, `${runId}-warmup-stats.csv`),
                );
                await verifyComparisonFixtures(trips);
                await reseedDatabase(BASELINE_DATASET, reference.anchor);
                const lockFile = resolve(resultsDirectory, `${runId}-lock-waits.csv`);
                const result = await collectPostgresLockWaits(
                    () =>
                        monitoredK6(
                            "booking-comparison",
                            `${runId}-summary`,
                            {
                                ratePerMinute: 60,
                                duration: "60s",
                                preAllocatedVUs: 1,
                                maxVUs: 1,
                                rawSamples: true,
                            },
                            resolve(resultsDirectory, `${runId}-stats.csv`),
                        ),
                    lockFile,
                );
                const summary = JSON.parse(
                    await readFile(resolve(repositoryRoot, result.resultPath), "utf8"),
                );
                const batches = summary.metrics.iterations?.count;
                if (!Number.isInteger(batches) || batches < 1)
                    throw new Error("Missing booking batches");
                const overlap = await analyzePurchaseOverlap(
                    resolve(repositoryRoot, result.rawSamples),
                    batches,
                    5,
                );
                const finalState = await verifyComparisonFixtures(trips);
                await saveMetadata(runId, {
                    mode: "bookings-investigation",
                    variant: mode,
                    referenceBaseline: reference,
                    fixture: fixtureMetadata(fixture),
                    trips,
                    repeat,
                    warmup: warmup.resultPath,
                    duration: "60s",
                    batchesPerSecond: 1,
                    purchasesPerBatch: 5,
                    batches,
                    overlap,
                    finalState,
                    postgresLockWaits: `performance/results/${runId}-lock-waits.csv`,
                    dockerStats: `performance/results/${runId}-stats.csv`,
                    ...result,
                });
                completedRuns.push(runId);
                await persist();
            }
        }
        status = "passed";
    } catch (error) {
        status = "failed";
        errorMessage = error instanceof Error ? error.message : String(error);
        throw error;
    } finally {
        await persist();
        await dockerCompose(["stop", "app", "postgres"]);
        console.info(`Investigation ${status}: performance/results/${suiteId}-suite.json`);
    }
}

async function runLoad(stage) {
    if (stage === "pilot") return runPilotLoad();
    if (stage === "full") return runFullLoad();
    throw new Error(`Unknown performance load stage "${stage}"; expected "pilot" or "full"`);
}

async function runProfile(baselineId) {
    await assertDockerAvailable();
    await mkdir(resultsDirectory, { recursive: true });
    const reference = await referenceBaseline(baselineId);
    try {
        const fixture = await prepareDatabase(BASELINE_DATASET, reference?.anchor);
        const runId = `profile-browse-${timestampId()}`;
        const profileDirectory = "/tmp";
        const environment = {
            ...process.env,
            PERF_NODE_OPTIONS: `--cpu-prof --cpu-prof-dir=${profileDirectory} --heap-prof --heap-prof-dir=${profileDirectory}`,
        };
        await dockerCompose(
            ["up", "--detach", "--force-recreate", "--wait", "--wait-timeout", "180", "app"],
            environment,
        );
        await waitForEndpoint("/health/ready", { ready: true });
        const statsFile = resolve(resultsDirectory, `${runId}-docker-stats.csv`);
        const result = await monitoredK6(
            "browse",
            `${runId}-summary`,
            {
                duration: "3m",
                ratePerMinute: PROFILE_RATE_PER_MINUTE.browse,
            },
            statsFile,
        );
        await dockerCompose(["stop", "--timeout", "30", "app"], environment);
        const { stdout: appContainerId } = await execFileAsync(
            "docker",
            [...composeArgs, "ps", "--all", "--quiet", "app"],
            { cwd: repositoryRoot, windowsHide: true },
        );
        if (!appContainerId.trim()) {
            throw new Error("Unable to locate the stopped app container for Node profiles");
        }
        const nodeProfileDirectory = resolve(resultsDirectory, `${runId}-node-profiles`);
        await mkdir(nodeProfileDirectory, { recursive: true });
        await execFileAsync(
            "docker",
            ["cp", `${appContainerId.trim()}:/tmp/.`, nodeProfileDirectory],
            { cwd: repositoryRoot, windowsHide: true },
        );
        const profileFiles = await readdir(nodeProfileDirectory);
        for (const extension of [".cpuprofile", ".heapprofile"]) {
            const matching = profileFiles.filter((file) => file.endsWith(extension));
            if (
                matching.length === 0 ||
                !(
                    await Promise.all(
                        matching.map((file) => stat(resolve(nodeProfileDirectory, file))),
                    )
                ).every((file) => file.size > 0)
            ) {
                throw new Error(`Node profile output is missing a nonempty ${extension} file`);
            }
        }
        await saveMetadata(runId, {
            mode: "profile",
            referenceBaseline: reference,
            profile: "browse",
            duration: "3m",
            ratePerMinute: PROFILE_RATE_PER_MINUTE.browse,
            preAllocatedVUs: 1,
            maxVUs: 2,
            targetRequestsPerSecond: PROFILE_RATE_PER_MINUTE.browse / 60,
            fixture: fixtureMetadata(fixture),
            k6Summary: result.resultPath,
            databaseMetrics: result.databaseMetrics,
            sqlQuerySamples: result.sqlQuerySamples,
            poolAcquireSamples: result.poolAcquireSamples,
            databaseFailures: result.databaseFailures,
            droppedIterations: result.droppedIterations,
            dockerStats: `performance/results/${runId}-docker-stats.csv`,
            nodeProfileDirectory: `performance/results/${runId}-node-profiles/`,
            elapsedMs: result.elapsedMs,
        });
        console.info(`Node profile results: performance/results/${runId}.json`);
    } finally {
        await dockerCompose(["stop", "app", "postgres"]);
    }
}

async function resetEnvironment() {
    await assertDockerAvailable();
    await dockerCompose(["down", "--volumes", "--remove-orphans"]);
    console.info(
        "Stopped the dedicated performance project and removed its named database volume.",
    );
}

async function stopEnvironment() {
    await assertDockerAvailable();
    await dockerCompose(["down", "--remove-orphans"]);
}

async function getSourceTreeFingerprint() {
    const [{ stdout: changedOutput }, { stdout: untrackedOutput }] = await Promise.all([
        execFileAsync("git", ["diff", "--name-only", "-z", "HEAD"], {
            cwd: repositoryRoot,
            windowsHide: true,
        }),
        execFileAsync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
            cwd: repositoryRoot,
            windowsHide: true,
        }),
    ]);
    const paths = [
        ...new Set(`${changedOutput}${untrackedOutput}`.split("\0").filter(Boolean)),
    ].sort();
    const fingerprint = createHash("sha256");
    for (const path of paths) {
        fingerprint.update(path);
        fingerprint.update("\0");
        try {
            fingerprint.update(await readFile(resolve(repositoryRoot, path)));
        } catch (error) {
            if (error?.code !== "ENOENT") throw error;
            fingerprint.update("<deleted>");
        }
        fingerprint.update("\0");
    }
    return {
        sha256: fingerprint.digest("hex"),
        dirty: paths.length > 0,
        paths,
    };
}

async function main() {
    const mode = process.argv[2];
    if (
        ![
            "smoke",
            "load",
            "calibrate",
            "pre-extraction",
            "contention",
            "last-seat",
            "explain",
            "investigate",
            "profile",
            "down",
            "reset",
        ].includes(mode)
    ) {
        throw new Error(
            "Usage: node scripts/performance/run.mjs <smoke|load [pilot|full]|calibrate [standard|large-rates|large-20]|pre-extraction|contention [baseline-id]|last-seat [baseline-id]|explain <baseline-id>|profile [baseline-id]|down|reset>",
        );
    }

    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
        cwd: repositoryRoot,
        windowsHide: true,
    });
    process.env.GIT_COMMIT = stdout.trim();
    const { stdout: treeOutput } = await execFileAsync("git", ["rev-parse", "HEAD^{tree}"], {
        cwd: repositoryRoot,
        windowsHide: true,
    });
    process.env.GIT_TREE = treeOutput.trim();
    const sourceTree = await getSourceTreeFingerprint();
    process.env.SOURCE_TREE_SHA256 = sourceTree.sha256;
    process.env.SOURCE_TREE_DIRTY = String(sourceTree.dirty);
    process.env.SOURCE_TREE_PATHS = JSON.stringify(sourceTree.paths);
    await dockerCompose(["config", "--quiet"]);
    if (mode === "smoke") return runSmoke();
    if (mode === "load") return runLoad(process.argv[3] ?? "pilot");
    if (mode === "calibrate") return runCalibration(process.argv[3] ?? "standard");
    if (mode === "pre-extraction") return runPreExtractionBaseline();
    if (mode === "contention") return runContention(process.argv[3]);
    if (mode === "last-seat") return runLastSeatContention(process.argv[3]);
    if (mode === "explain") return runExplain(process.argv[3]);
    if (mode === "investigate") return runInvestigation(process.argv[3]);
    if (mode === "profile") return runProfile(process.argv[3]);
    if (mode === "reset") return resetEnvironment();
    return stopEnvironment();
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Performance command failed");
    process.exitCode = 1;
});
