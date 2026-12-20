import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import type { OnApplicationShutdown, OnModuleInit } from "@nestjs/common";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { StructuredLogger } from "./structured-logger.js";

export interface SqlResult<Row extends QueryResultRow = QueryResultRow> {
    rows: Row[];
    rowCount: number;
}

export interface SqlExecutor {
    query<Row extends QueryResultRow = QueryResultRow>(
        operation: string,
        text: string,
        values?: unknown[],
    ): Promise<SqlResult<Row>>;
}

interface PgFailure {
    code?: unknown;
}

interface RequiredIndex {
    name: string;
    unique: boolean;
    definition: string;
}

interface IndexReadinessRow extends QueryResultRow {
    index_name: string;
    healthy: boolean;
}

const STARTUP_ATTEMPTS = 3;
const MAX_TRANSACTION_RETRIES = 3;
const RETRY_DELAYS_MS = [25, 50, 100];
const UUID_OPERATION_SEGMENT = /:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function isRequiredIndex(value: unknown): value is RequiredIndex {
    return (
        typeof value === "object" &&
        value !== null &&
        "name" in value &&
        typeof value.name === "string" &&
        /^[a-z][a-z0-9_]*$/.test(value.name) &&
        "unique" in value &&
        typeof value.unique === "boolean" &&
        "definition" in value &&
        typeof value.definition === "string" &&
        value.definition.length > 0
    );
}

function retryDelay(index: number): number {
    return RETRY_DELAYS_MS[index] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1] ?? 100;
}

export interface PerformanceTimingSummary {
    samples: number;
    meanMs: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
}

export interface DatabasePerformanceMetrics {
    sql: {
        total: PerformanceTimingSummary | null;
        byOperation: Record<string, PerformanceTimingSummary>;
    };
    poolAcquire: {
        total: PerformanceTimingSummary | null;
        byOperation: Record<string, PerformanceTimingSummary>;
    };
    failures: {
        queries: number;
        connections: number;
    };
}

function summarizeTimings(samples: number[]): PerformanceTimingSummary | null {
    if (samples.length === 0) return null;
    const sorted = [...samples].sort((left, right) => left - right);
    const percentile = (quantile: number) => {
        const index = (sorted.length - 1) * quantile;
        const lower = Math.floor(index);
        const upper = Math.ceil(index);
        const lowerValue = sorted[lower] ?? 0;
        const upperValue = sorted[upper] ?? lowerValue;
        return lowerValue + (upperValue - lowerValue) * (index - lower);
    };
    return {
        samples: sorted.length,
        meanMs: samples.reduce((total, value) => total + value, 0) / samples.length,
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
        p99Ms: percentile(0.99),
        maxMs: sorted[sorted.length - 1] ?? 0,
    };
}

function summarizeTimingMap(
    timings: Map<string, number[]>,
): Record<string, PerformanceTimingSummary> {
    const summaries: Record<string, PerformanceTimingSummary> = {};
    for (const [operation, samples] of timings) {
        const summary = summarizeTimings(samples);
        if (summary) summaries[operation] = summary;
    }
    return summaries;
}

export function postgresErrorCode(error: unknown): string | undefined {
    if (typeof error !== "object" || error === null || !("code" in error)) {
        return undefined;
    }
    const code = (error as PgFailure).code;
    return typeof code === "string" ? code : undefined;
}

export function isDatabaseUnavailable(error: unknown): boolean {
    const code = postgresErrorCode(error);
    return Boolean(
        code &&
        (code.startsWith("08") ||
            [
                "53300",
                "57P01",
                "57P02",
                "57P03",
                "57P04",
                "ECONNREFUSED",
                "ECONNRESET",
                "ETIMEDOUT",
                "EHOSTUNREACH",
                "ENETUNREACH",
                "ENOTFOUND",
            ].includes(code)),
    );
}

function isRetryableTransactionError(error: unknown): boolean {
    const code = postgresErrorCode(error);
    return code === "40001" || code === "40P01";
}

function sleep(milliseconds: number): Promise<void> {
    return new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));
}

@Injectable()
export class DatabaseService implements OnModuleInit, OnApplicationShutdown {
    private pool: Pool | undefined;
    private requiredIndexes: RequiredIndex[] | undefined;
    private indexValidationQuery: string | undefined;
    private readonly performanceMetricsEnabled = process.env.PERFORMANCE_METRICS_ENABLED === "true";
    private readonly sqlTimings = new Map<string, number[]>();
    private readonly poolAcquireTimings = new Map<string, number[]>();
    private queryFailureCount = 0;
    private connectionFailureCount = 0;

    constructor(private readonly logger: StructuredLogger) {}

    async onModuleInit(): Promise<void> {
        const connectionString = process.env.DATABASE_URL;
        if (!connectionString) {
            throw new Error("DATABASE_URL must be configured before application startup");
        }

        const pool = new Pool({
            connectionString,
            max: 10,
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis: 5_000,
            application_name: "autobusua-api",
        });
        this.pool = pool;
        pool.on("error", (error: Error) => {
            this.logger.error("database.pool.idle_client_error", error.stack);
        });

        let lastError: unknown;
        for (let attempt = 1; attempt <= STARTUP_ATTEMPTS; attempt += 1) {
            try {
                await pool.query("SELECT now()");
                this.logger.log("database.startup.connection_verified", { attempt });
                await this.applyMigrations();
                this.requiredIndexes = await this.readRequiredIndexes();
                this.indexValidationQuery = await this.readIndexValidationQuery();
                return;
            } catch (error) {
                lastError = error;
                this.logger.error("database.startup.attempt_failed", undefined, {
                    attempt,
                    errorCode: postgresErrorCode(error) ?? null,
                });
                if (!isDatabaseUnavailable(error) || attempt === STARTUP_ATTEMPTS) {
                    await this.closePool();
                    throw error;
                }
                await sleep(retryDelay(attempt - 1) + Math.floor(Math.random() * 25));
            }
        }

        await this.closePool();
        throw new Error(
            `PostgreSQL startup failed after ${STARTUP_ATTEMPTS} attempts: ${String(lastError)}`,
        );
    }

    async onApplicationShutdown(): Promise<void> {
        await this.closePool();
    }

    getPerformanceMetrics(): DatabasePerformanceMetrics | undefined {
        if (!this.performanceMetricsEnabled) return undefined;
        return {
            sql: {
                total: summarizeTimings([...this.sqlTimings.values()].flat()),
                byOperation: summarizeTimingMap(this.sqlTimings),
            },
            poolAcquire: {
                total: summarizeTimings([...this.poolAcquireTimings.values()].flat()),
                byOperation: summarizeTimingMap(this.poolAcquireTimings),
            },
            failures: {
                queries: this.queryFailureCount,
                connections: this.connectionFailureCount,
            },
        };
    }

    resetPerformanceMetrics(): boolean {
        if (!this.performanceMetricsEnabled) return false;
        this.sqlTimings.clear();
        this.poolAcquireTimings.clear();
        this.queryFailureCount = 0;
        this.connectionFailureCount = 0;
        return true;
    }

    async query<Row extends QueryResultRow = QueryResultRow>(
        operation: string,
        text: string,
        values: unknown[] = [],
    ): Promise<SqlResult<Row>> {
        let client: PoolClient | undefined;
        let queryStartedAt: number | undefined;
        try {
            client = await this.connect(operation);
            queryStartedAt = performance.now();
            const result = await client.query<Row>(text, values);
            const rowCount = result.rowCount ?? result.rows.length;
            const durationMs = performance.now() - queryStartedAt;
            this.recordTiming(this.sqlTimings, operation, durationMs);
            this.logger.debug("database.query.completed", {
                operation,
                rowCount,
                durationMs,
            });
            return { rows: result.rows, rowCount };
        } catch (error) {
            if (this.performanceMetricsEnabled) this.queryFailureCount += 1;
            this.logger.error("database.query.failed", undefined, {
                operation,
                errorCode: postgresErrorCode(error) ?? null,
                durationMs:
                    queryStartedAt === undefined ? null : performance.now() - queryStartedAt,
            });
            if (isDatabaseUnavailable(error)) {
                throw new ServiceUnavailableException("Database temporarily unavailable");
            }
            throw error;
        } finally {
            client?.release();
        }
    }

    async checkReadiness(): Promise<void> {
        await this.query("health.readiness", "SELECT now()");
        const requiredIndexes = this.requiredIndexes ?? (await this.readRequiredIndexes());
        const result = await this.query<IndexReadinessRow>(
            "health.readiness.indexes",
            this.indexValidationQuery ?? (await this.readIndexValidationQuery()),
            [JSON.stringify(requiredIndexes)],
        );
        if (
            result.rows.length !== requiredIndexes.length ||
            result.rows.some((row) => !row.healthy)
        ) {
            throw new ServiceUnavailableException("Required database indexes are not ready");
        }
    }

    async withTransaction<T>(
        operation: string,
        work: (executor: SqlExecutor) => Promise<T>,
        retrySerializationFailures = false,
        readOnlySnapshot = false,
    ): Promise<T> {
        for (let attempt = 1; ; attempt += 1) {
            const client = await this.connect(operation);
            let transactionStarted = false;
            let retryDelayIndex: number | undefined;
            try {
                await client.query(
                    readOnlySnapshot ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
                );
                transactionStarted = true;
                const result = await work(this.createClientExecutor(client, operation));
                await client.query("COMMIT");
                this.logger.debug("database.transaction.committed", {
                    operation,
                    attempt,
                });
                return result;
            } catch (error) {
                if (transactionStarted) {
                    try {
                        await client.query("ROLLBACK");
                    } catch (rollbackError) {
                        this.logger.error("database.transaction.rollback_failed", undefined, {
                            operation,
                            errorCode: postgresErrorCode(rollbackError) ?? null,
                        });
                    }
                }
                const canRetry =
                    retrySerializationFailures &&
                    isRetryableTransactionError(error) &&
                    attempt <= MAX_TRANSACTION_RETRIES;
                this.logger.error("database.transaction.failed", undefined, {
                    operation,
                    attempt,
                    errorCode: postgresErrorCode(error) ?? null,
                    retrying: canRetry,
                });
                if (!canRetry) {
                    if (isDatabaseUnavailable(error)) {
                        throw new ServiceUnavailableException("Database temporarily unavailable");
                    }
                    throw error;
                }
                retryDelayIndex = Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1);
            } finally {
                client.release();
            }
            if (retryDelayIndex !== undefined) {
                await sleep(retryDelay(retryDelayIndex) + Math.floor(Math.random() * 25));
            }
        }
    }

    withReadSnapshot<T>(
        operation: string,
        work: (executor: SqlExecutor) => Promise<T>,
    ): Promise<T> {
        return this.withTransaction(operation, work, true, true);
    }

    private async applyMigrations(): Promise<void> {
        const migrationDirectory = fileURLToPath(
            new URL("../../database/migrations/", import.meta.url),
        );
        const migrationFiles = (await readdir(migrationDirectory))
            .filter((file) => /^\d+[-_].+\.sql$/.test(file))
            .sort();
        const client = await this.connect("database.migrations");
        let lockAcquired = false;
        try {
            await client.query("SELECT pg_advisory_lock($1)", [746386507412]);
            lockAcquired = true;
            await client.query(
                `CREATE TABLE IF NOT EXISTS schema_migrations (
                    version text PRIMARY KEY,
                    applied_at timestamptz NOT NULL DEFAULT now()
                )`,
            );
            const appliedResult = await client.query<{ version: string }>(
                "SELECT version FROM schema_migrations",
            );
            const applied = new Set(appliedResult.rows.map((row) => row.version));

            for (const file of migrationFiles) {
                if (applied.has(file)) {
                    continue;
                }
                const sql = await readFile(resolve(migrationDirectory, file), "utf8");
                await client.query("BEGIN");
                try {
                    await client.query(sql);
                    await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [
                        file,
                    ]);
                    await client.query("COMMIT");
                    this.logger.log("database.migration.applied", { migration: file });
                } catch (error) {
                    try {
                        await client.query("ROLLBACK");
                    } catch (rollbackError) {
                        this.logger.error("database.migration.rollback_failed", undefined, {
                            migration: file,
                            errorCode: postgresErrorCode(rollbackError) ?? null,
                        });
                    }
                    throw error;
                }
            }
        } finally {
            if (lockAcquired) {
                try {
                    await client.query("SELECT pg_advisory_unlock($1)", [746386507412]);
                } catch (error) {
                    this.logger.error("database.migration.unlock_failed", undefined, {
                        errorCode: postgresErrorCode(error) ?? null,
                    });
                }
            }
            client.release();
        }
    }

    private async readRequiredIndexes(): Promise<RequiredIndex[]> {
        const manifestPath = fileURLToPath(
            new URL("../../database/index-operations/manifest.json", import.meta.url),
        );
        const manifestContent = await readFile(manifestPath, "utf8");
        const manifest: unknown = JSON.parse(manifestContent);
        if (!Array.isArray(manifest) || manifest.length === 0 || !manifest.every(isRequiredIndex)) {
            throw new Error("database/index-operations/manifest.json is invalid");
        }
        const names = new Set(manifest.map((index) => index.name));
        if (names.size !== manifest.length) {
            throw new Error("database/index-operations/manifest.json contains duplicate names");
        }
        return manifest;
    }

    private async readIndexValidationQuery(): Promise<string> {
        return readFile(
            fileURLToPath(
                new URL("../../database/index-operations/validation.query", import.meta.url),
            ),
            "utf8",
        );
    }

    private async connect(operation: string): Promise<PoolClient> {
        const measurePoolWait = process.env.PERFORMANCE_METRICS_ENABLED === "true";
        const startedAt = measurePoolWait ? performance.now() : 0;
        try {
            const pool = this.requirePool();
            const client = await pool.connect();
            this.recordTiming(
                this.poolAcquireTimings,
                operation,
                measurePoolWait ? performance.now() - startedAt : 0,
            );
            return client;
        } catch (error) {
            if (this.performanceMetricsEnabled) this.connectionFailureCount += 1;
            if (measurePoolWait) {
                this.recordTiming(
                    this.poolAcquireTimings,
                    operation,
                    performance.now() - startedAt,
                );
            }
            this.logger.error("database.connection.failed", undefined, {
                operation,
                errorCode: postgresErrorCode(error) ?? null,
                waitMs: measurePoolWait ? performance.now() - startedAt : null,
            });
            throw error;
        }
    }

    private createClientExecutor(client: PoolClient, transaction: string): SqlExecutor {
        return {
            query: async <Row extends QueryResultRow = QueryResultRow>(
                operation: string,
                text: string,
                values: unknown[] = [],
            ): Promise<SqlResult<Row>> => {
                const startedAt = performance.now();
                try {
                    const result = await client.query<Row>(text, values);
                    const rowCount = result.rowCount ?? result.rows.length;
                    const durationMs = performance.now() - startedAt;
                    this.recordTiming(this.sqlTimings, `${transaction}.${operation}`, durationMs);
                    this.logger.debug("database.query.completed", {
                        operation: `${transaction}.${operation}`,
                        rowCount,
                        durationMs,
                    });
                    return { rows: result.rows, rowCount };
                } catch (error) {
                    if (this.performanceMetricsEnabled) this.queryFailureCount += 1;
                    this.logger.error("database.query.failed", undefined, {
                        operation: `${transaction}.${operation}`,
                        errorCode: postgresErrorCode(error) ?? null,
                        durationMs: performance.now() - startedAt,
                    });
                    if (isDatabaseUnavailable(error)) {
                        throw new ServiceUnavailableException("Database temporarily unavailable");
                    }
                    throw error;
                }
            },
        };
    }

    private requirePool(): Pool {
        if (!this.pool) {
            throw new Error("Database pool has not been initialized");
        }
        return this.pool;
    }

    private recordTiming(timings: Map<string, number[]>, operation: string, durationMs: number) {
        if (!this.performanceMetricsEnabled) return;
        const metricOperation = operation.replace(UUID_OPERATION_SEGMENT, "");
        const samples = timings.get(metricOperation) ?? [];
        samples.push(durationMs);
        timings.set(metricOperation, samples);
    }

    private async closePool(): Promise<void> {
        if (this.pool) {
            const pool = this.pool;
            this.pool = undefined;
            await pool.end();
            this.logger.log("database.pool.closed");
        }
    }
}
