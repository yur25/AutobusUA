import { describe, expect, it, vi } from "vitest";
import { applyIndexOperation, loadIndexOperations } from "./apply-index-operations.mjs";

describe("manual index operations", () => {
    it("loads the required index set and checks each concurrent SQL file", async () => {
        const operations = await loadIndexOperations();

        expect(operations).toHaveLength(7);
        expect(operations.filter((operation) => operation.unique)).toHaveLength(2);
        expect(operations.map((operation) => operation.name)).not.toContain(
            "user_session_expiry_idx",
        );
        expect(operations.every((operation) => operation.sql.includes("INDEX CONCURRENTLY"))).toBe(
            true,
        );
    });

    it("does not rebuild a valid index with the expected uniqueness", async () => {
        const operation = (await loadIndexOperations())[0];
        if (!operation) {
            throw new Error("Expected an index operation");
        }
        const client = {
            query: vi.fn(async () => ({
                rows: [{ valid: true, ready: true, is_unique: operation.unique }],
            })),
        };

        await expect(applyIndexOperation(client, operation)).resolves.toBe("already-valid");
        expect(client.query).toHaveBeenCalledTimes(1);
    });

    it("validates a created index without wrapping it in a transaction", async () => {
        const operation = (await loadIndexOperations())[0];
        if (!operation) {
            throw new Error("Expected an index operation");
        }
        let inspectionCount = 0;
        const statements = [];
        const client = {
            query: vi.fn(async (statement) => {
                statements.push(statement);
                if (statement.trimStart().startsWith("SELECT index_state")) {
                    inspectionCount += 1;
                    return {
                        rows:
                            inspectionCount === 1
                                ? []
                                : [
                                      {
                                          valid: true,
                                          ready: true,
                                          is_unique: operation.unique,
                                      },
                                  ],
                    };
                }
                return { rows: [] };
            }),
        };

        await expect(applyIndexOperation(client, operation)).resolves.toBe("created");
        expect(statements).toContain(operation.sql);
        expect(statements).not.toContain("BEGIN");
    });

    it("reports invalid-index recovery without dropping the index automatically", async () => {
        const operation = (await loadIndexOperations()).find((item) => item.unique);
        if (!operation) {
            throw new Error("Expected a unique index operation");
        }
        let inspectionCount = 0;
        const client = {
            query: vi.fn(async (statement) => {
                if (statement.trimStart().startsWith("SELECT index_state")) {
                    inspectionCount += 1;
                    return {
                        rows:
                            inspectionCount === 1
                                ? []
                                : [{ valid: false, ready: false, is_unique: true }],
                    };
                }
                throw Object.assign(new Error("duplicate key"), { code: "23505" });
            }),
        };

        await expect(applyIndexOperation(client, operation)).rejects.toThrow(
            "DROP INDEX CONCURRENTLY",
        );
        expect(client.query).not.toHaveBeenCalledWith(
            expect.stringContaining("DROP INDEX CONCURRENTLY"),
        );
    });
});
