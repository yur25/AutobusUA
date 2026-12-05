import console from "node:console";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import process from "node:process";
import { resolve } from "node:path";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "pg";

const operationDirectory = fileURLToPath(new URL("../database/index-operations/", import.meta.url));
const manifestPath = resolve(operationDirectory, "manifest.json");
const indexStateQuery = `
    SELECT index_state.indisvalid AS valid,
           index_state.indisready AS ready,
           index_state.indisunique AS is_unique
    FROM pg_class AS index_relation
    JOIN pg_namespace AS index_schema
      ON index_schema.oid = index_relation.relnamespace
    JOIN pg_index AS index_state
      ON index_state.indexrelid = index_relation.oid
    WHERE index_schema.nspname = 'public'
      AND index_relation.relname = $1
      AND index_relation.relkind = 'i'
`;
const advisoryLockId = 746386507413;

function isManifestEntry(value) {
    return (
        typeof value === "object" &&
        value !== null &&
        "name" in value &&
        typeof value.name === "string" &&
        /^[a-z][a-z0-9_]*$/.test(value.name) &&
        "unique" in value &&
        typeof value.unique === "boolean"
    );
}

export async function loadIndexOperations() {
    const manifestContent = await readFile(manifestPath, "utf8");
    const manifestValue = JSON.parse(manifestContent);
    if (
        !Array.isArray(manifestValue) ||
        manifestValue.length === 0 ||
        !manifestValue.every(isManifestEntry)
    ) {
        throw new Error("database/index-operations/manifest.json is invalid");
    }

    const names = new Set(manifestValue.map((entry) => entry.name));
    if (names.size !== manifestValue.length) {
        throw new Error("database/index-operations/manifest.json contains duplicate names");
    }

    const sqlFiles = (await readdir(operationDirectory))
        .filter((file) => file.endsWith(".sql"))
        .sort();
    const expectedFiles = [...names].map((name) => `${name}.sql`).sort();
    if (JSON.stringify(sqlFiles) !== JSON.stringify(expectedFiles)) {
        throw new Error("Index operation SQL files do not match the manifest");
    }

    return Promise.all(
        manifestValue.map(async ({ name, unique }) => {
            const sql = (await readFile(resolve(operationDirectory, `${name}.sql`), "utf8")).trim();
            const match =
                /^CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+([a-z][a-z0-9_]*)\s+ON\b/i.exec(sql);
            if (
                !match ||
                match[2] !== name ||
                Boolean(match[1]) !== unique ||
                !sql.endsWith(";") ||
                sql.slice(0, -1).includes(";")
            ) {
                throw new Error(
                    `Index operation ${name} must be one matching CREATE INDEX CONCURRENTLY statement`,
                );
            }
            return { name, unique, sql };
        }),
    );
}

async function inspectIndex(client, name) {
    const result = await client.query(indexStateQuery, [name]);
    return result.rows[0];
}

function postgresErrorCode(error) {
    if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
    ) {
        return error.code;
    }
    return undefined;
}

function invalidIndexRecovery(name) {
    return `Inspect the index and, after confirming it is safe to remove, run DROP INDEX CONCURRENTLY IF EXISTS public.${name}; then correct the cause and retry.`;
}

export async function applyIndexOperation(client, operation) {
    const existing = await inspectIndex(client, operation.name);
    if (existing) {
        if (existing.valid && existing.ready && existing.is_unique === operation.unique) {
            return "already-valid";
        }
        throw new Error(
            `Index ${operation.name} already exists but is invalid, unready, or has unexpected uniqueness. ${invalidIndexRecovery(operation.name)}`,
        );
    }

    try {
        await client.query(operation.sql);
    } catch (error) {
        const code = postgresErrorCode(error) ?? "unknown";
        let residue;
        try {
            residue = await inspectIndex(client, operation.name);
        } catch {
            throw new Error(
                `Index ${operation.name} creation failed with PostgreSQL error ${code}; its catalog state could not be inspected. Check the database before retrying.`,
                { cause: error },
            );
        }

        const recovery = residue
            ? ` A catalog entry remains. ${invalidIndexRecovery(operation.name)}`
            : " No index remains; correct the cause and retry.";
        const duplicateGuidance = operation.unique
            ? " Check for duplicate rows before retrying the unique index."
            : "";
        throw new Error(
            `Index ${operation.name} creation failed with PostgreSQL error ${code}.${duplicateGuidance}${recovery}`,
            { cause: error },
        );
    }

    const created = await inspectIndex(client, operation.name);
    if (!created || !created.valid || !created.ready || created.is_unique !== operation.unique) {
        throw new Error(
            `Index ${operation.name} did not pass catalog validation after creation. ${invalidIndexRecovery(operation.name)}`,
        );
    }
    return "created";
}

export async function runIndexOperations(connectionString) {
    const client = new Client({
        connectionString,
        connectionTimeoutMillis: 10_000,
        application_name: "autobusua-index-operations",
    });
    let lockAcquired = false;
    try {
        await client.connect();
        await client.query("SELECT pg_advisory_lock($1)", [advisoryLockId]);
        lockAcquired = true;
        for (const operation of await loadIndexOperations()) {
            const outcome = await applyIndexOperation(client, operation);
            console.info(`Index ${operation.name}: ${outcome}`);
        }
    } finally {
        try {
            if (lockAcquired) {
                await client.query("SELECT pg_advisory_unlock($1)", [advisoryLockId]);
            }
        } finally {
            await client.end();
        }
    }
}

function databaseTargetFromUrl(connectionString) {
    const url = new URL(connectionString);
    if (!["postgres:", "postgresql:"].includes(url.protocol)) {
        throw new Error("DATABASE_URL must use the PostgreSQL protocol");
    }
    const databaseName = decodeURIComponent(url.pathname.slice(1));
    return { databaseName, target: `${url.hostname}/${databaseName}` };
}

function loadEnvironmentFile(filename) {
    const environmentPath = resolve(process.cwd(), filename);
    if (existsSync(environmentPath)) {
        process.loadEnvFile(environmentPath);
    }
}

async function main() {
    const args = process.argv.slice(2);
    const testMode = args.length === 1 && args[0] === "--test";
    const targetArgument =
        args.length === 1 && args[0].startsWith("--target=") ? args[0].slice(9) : undefined;
    if (!testMode && !targetArgument) {
        throw new Error(
            "Specify --test for the dedicated test database or --target=<host>/<database-name> for an explicitly confirmed manual target",
        );
    }

    let connectionString;
    if (testMode) {
        loadEnvironmentFile(".env.test");
        connectionString = process.env.TEST_DATABASE_URL;
        if (!connectionString) {
            throw new Error("Set TEST_DATABASE_URL before applying test index operations");
        }
        if (databaseTargetFromUrl(connectionString).databaseName !== "autobusua_test") {
            throw new Error("Test index operations are restricted to autobusua_test");
        }
    } else {
        if (process.env.GITHUB_ACTIONS === "true") {
            throw new Error("Manual index operations are not permitted from GitHub Actions");
        }
        loadEnvironmentFile(".env");
        connectionString = process.env.DATABASE_URL;
        if (!connectionString) {
            throw new Error("Set DATABASE_URL before applying index operations");
        }
        if (databaseTargetFromUrl(connectionString).target !== targetArgument) {
            throw new Error("The --target host/database does not match DATABASE_URL");
        }
    }

    await runIndexOperations(connectionString);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        await main();
    } catch (error) {
        console.error(error instanceof Error ? error.message : "Index operation failed");
        process.exitCode = 1;
    }
}
