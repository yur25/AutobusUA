import { randomUUID } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyIndexOperation, loadIndexOperations } from "../../scripts/apply-index-operations.mjs";
import { DatabaseService } from "../../src/common/database.service.js";
import { createLogger } from "../test-helpers.js";

describe("concurrent index operation recovery", () => {
    let client: Client;
    let database: DatabaseService | undefined;

    beforeAll(async () => {
        const connectionString = process.env.TEST_DATABASE_URL;
        if (!connectionString) {
            throw new Error("Set TEST_DATABASE_URL to the dedicated autobusua_test database");
        }
        if (decodeURIComponent(new URL(connectionString).pathname.slice(1)) !== "autobusua_test") {
            throw new Error("Index operation tests are restricted to autobusua_test");
        }
        process.env.DATABASE_URL = connectionString;
        client = new Client({ connectionString });
        await client.connect();
    });

    afterAll(async () => {
        await database?.onApplicationShutdown();
        await client?.end();
    });

    it("recovers from a failed unique concurrent build without automatic cleanup", async () => {
        const suffix = randomUUID().replace(/-/g, "").slice(0, 16);
        const tableName = `ac10_index_recovery_${suffix}`;
        const indexName = `${tableName}_unique_idx`;
        const operation = {
            name: indexName,
            unique: true,
            sql: `CREATE UNIQUE INDEX CONCURRENTLY ${indexName} ON public.${tableName} (value) WHERE active;`,
        };
        let tableCreated = false;

        try {
            await client.query(
                `CREATE TABLE public.${tableName} (
                        id bigserial PRIMARY KEY,
                        value text NOT NULL,
                        active boolean NOT NULL
                    )`,
            );
            tableCreated = true;
            await client.query(
                `INSERT INTO public.${tableName} (value, active)
                     VALUES ('duplicate', true), ('duplicate', true)`,
            );

            await expect(applyIndexOperation(client, operation)).rejects.toThrow(
                "DROP INDEX CONCURRENTLY",
            );
            const failedIndex = await client.query(
                `SELECT indisvalid FROM pg_index
                     WHERE indexrelid = 'public.${indexName}'::regclass`,
            );
            expect(failedIndex.rows[0]?.indisvalid).toBe(false);

            await client.query(`DROP INDEX CONCURRENTLY public.${indexName}`);
            await client.query(
                `DELETE FROM public.${tableName}
                     WHERE id = (
                         SELECT max(id) FROM public.${tableName} WHERE value = 'duplicate'
                     )`,
            );
            await expect(applyIndexOperation(client, operation)).resolves.toBe("created");

            const validIndex = await client.query(
                `SELECT indisvalid, indisready, indisunique FROM pg_index
                     WHERE indexrelid = 'public.${indexName}'::regclass`,
            );
            expect(validIndex.rows[0]).toEqual({
                indisvalid: true,
                indisready: true,
                indisunique: true,
            });
        } finally {
            if (tableCreated) {
                await client.query(`DROP TABLE IF EXISTS public.${tableName}`);
            }
        }
    }, 30_000);

    it("keeps readiness unavailable while a required index is missing", async () => {
        const operation = (await loadIndexOperations()).find(
            (item) => item.name === "trip_departure_id_idx",
        );
        if (!operation) {
            throw new Error("Expected trip_departure_id_idx in the index manifest");
        }

        database = new DatabaseService(createLogger());
        await database.onModuleInit();
        await client.query(`DROP INDEX CONCURRENTLY public.${operation.name}`);
        try {
            await expect(database.checkReadiness()).rejects.toBeInstanceOf(
                ServiceUnavailableException,
            );
            await expect(applyIndexOperation(client, operation)).resolves.toBe("created");
            await expect(database.checkReadiness()).resolves.toBeUndefined();
        } finally {
            const indexState = await client.query(
                `SELECT indisvalid, indisready FROM pg_index
                 WHERE indexrelid = 'public.${operation.name}'::regclass`,
            );
            const state = indexState.rows[0];
            if (!state?.indisvalid || !state.indisready) {
                if (state) {
                    await client.query(
                        `DROP INDEX CONCURRENTLY IF EXISTS public.${operation.name}`,
                    );
                }
                await applyIndexOperation(client, operation);
            }
            await database.onApplicationShutdown();
        }
    });
});
