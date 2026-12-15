import { describe, expect, it, vi } from "vitest";
import { collectExplainPlans } from "./explain.mjs";

function fakeClient({ database = "autobusua_perf", failWrite = false } = {}) {
    return {
        query: vi.fn(async (sql) => {
            if (sql.startsWith("SELECT current_database")) {
                return { rows: [{ database_name: database, measured_at: new Date() }] };
            }
            if (sql.startsWith("SELECT t.id AS ticket_id")) {
                return { rows: [{ ticket_id: "ticket", trip_id: "trip", occupied_seats: 2 }] };
            }
            if (sql.startsWith("SELECT status, cancelled_at")) {
                return { rows: [{ status: "ACTIVE", cancelled_at: null }] };
            }
            if (sql.startsWith("SELECT occupied_seats")) return { rows: [{ occupied_seats: 2 }] };
            if (sql.startsWith("EXPLAIN")) {
                if (failWrite && sql.includes("UPDATE ticket")) throw new Error("write failed");
                return { rows: [{ "QUERY PLAN": [{ Plan: { Plans: [{ "Actual Rows": 1 }] } }] }] };
            }
            return { rows: [{}] };
        }),
    };
}

describe("EXPLAIN collection safety", () => {
    it("refuses other databases before issuing EXPLAIN", async () => {
        const client = fakeClient({ database: "autobusua_test" });
        await expect(collectExplainPlans(client)).rejects.toThrow("database other than");
        expect(client.query).toHaveBeenCalledTimes(1);
    });

    it("rolls back both write plans and verifies the state", async () => {
        const client = fakeClient();
        const result = await collectExplainPlans(client);
        expect(result.rollbackVerified).toBe(true);
        expect(client.query.mock.calls.filter(([sql]) => sql === "ROLLBACK")).toHaveLength(2);
    });

    it("rolls back when a write EXPLAIN fails", async () => {
        const client = fakeClient({ failWrite: true });
        await expect(collectExplainPlans(client)).rejects.toThrow("write failed");
        expect(client.query.mock.calls.at(-1)[0]).toBe("ROLLBACK");
    });
});
