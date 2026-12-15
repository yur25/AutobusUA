import { createHash } from "node:crypto";
import { performanceUuid } from "./guard.mjs";

const tripColumns = `id, carrier_id, origin, destination, departure_at, arrival_at,
                    price, capacity, occupied_seats, created_at`;
const applicationColumns = `id, applicant_id, full_name, phone, status, reviewed_by,
                        rejection_reason, created_at, reviewed_at`;
const ticketColumns = `t.id, t.passenger_id, t.trip_id, t.price, t.status, t.purchased_at, t.cancelled_at,
    tr.carrier_id AS trip_carrier_id, tr.origin AS trip_origin,
    tr.destination AS trip_destination, tr.departure_at AS trip_departure_at,
    tr.arrival_at AS trip_arrival_at, tr.price AS trip_price,
    tr.capacity AS trip_capacity, tr.occupied_seats AS trip_occupied_seats,
    tr.created_at AS trip_created_at`;

export async function collectExplainPlans(client) {
    const identity = await client.query(
        "SELECT current_database() AS database_name, version() AS version, now() AS measured_at",
    );
    if (identity.rows[0]?.database_name !== "autobusua_perf") {
        throw new Error("Refusing EXPLAIN on a database other than autobusua_perf");
    }

    const passenger = performanceUuid(1, 251);
    const carrier = performanceUuid(1, 1);
    const sessionHash = createHash("sha256").update("perf-passenger-session-0").digest("hex");
    const departureFrom = new Date(identity.rows[0].measured_at).toISOString();
    const available = "departure_at > now() AND occupied_seats < capacity";
    const searches = [
        {
            name: "route-date",
            where: `${available} AND position(lower($1) in lower(origin)) > 0 AND position(lower($2) in lower(destination)) > 0 AND departure_at >= $3::timestamptz`,
            values: ["Kyiv", "Lviv", departureFrom],
        },
        {
            name: "date",
            where: `${available} AND departure_at >= $1::timestamptz`,
            values: [departureFrom],
        },
        {
            name: "origin",
            where: `${available} AND position(lower($1) in lower(origin)) > 0`,
            values: ["Kyiv"],
        },
        { name: "available", where: available, values: [] },
    ];
    const cases = [];
    for (const search of searches) {
        cases.push(
            {
                name: `trips.count_search.${search.name}`,
                sql: `SELECT count(*)::text AS total FROM trip WHERE ${search.where}`,
                params: search.values,
            },
            {
                name: `trips.search.${search.name}`,
                sql: `SELECT ${tripColumns} FROM trip WHERE ${search.where} ORDER BY departure_at ASC, id ASC LIMIT $${search.values.length + 1} OFFSET $${search.values.length + 2}`,
                params: [...search.values, 20, 0],
            },
        );
    }
    for (const status of [null, "ACTIVE"]) {
        const label = status ?? "all";
        cases.push(
            {
                name: `bookings.count_tickets.${label}`,
                sql: `SELECT count(*)::text AS total FROM ticket WHERE passenger_id = $1 AND ($2::text IS NULL OR status = $2)`,
                params: [passenger, status],
            },
            {
                name: `bookings.list_tickets.${label}`,
                sql: `SELECT ${ticketColumns} FROM ticket t JOIN trip tr ON tr.id = t.trip_id WHERE t.passenger_id = $1 AND ($2::text IS NULL OR t.status = $2) ORDER BY t.purchased_at DESC, t.id ASC LIMIT $3 OFFSET $4`,
                params: [passenger, status, 20, 0],
            },
        );
    }
    cases.push(
        {
            name: "carriers.count_applications_by_applicant",
            sql: "SELECT count(*)::text AS total FROM carrier_application WHERE applicant_id = $1",
            params: [passenger],
        },
        {
            name: "carriers.list_applications_by_applicant",
            sql: `SELECT ${applicationColumns} FROM carrier_application WHERE applicant_id = $1 ORDER BY created_at DESC, id ASC LIMIT $2 OFFSET $3`,
            params: [passenger, 20, 0],
        },
        {
            name: "carriers.count_applications.all",
            sql: "SELECT count(*)::text AS total FROM carrier_application WHERE $1::text IS NULL OR status = $1",
            params: [null],
        },
        {
            name: "carriers.list_applications.all",
            sql: `SELECT ${applicationColumns} FROM carrier_application WHERE $1::text IS NULL OR status = $1 ORDER BY created_at DESC, id ASC LIMIT $2 OFFSET $3`,
            params: [null, 20, 0],
        },
        {
            name: "carriers.count_applications.pending",
            sql: "SELECT count(*)::text AS total FROM carrier_application WHERE $1::text IS NULL OR status = $1",
            params: ["PENDING"],
        },
        {
            name: "carriers.list_applications.pending",
            sql: `SELECT ${applicationColumns} FROM carrier_application WHERE $1::text IS NULL OR status = $1 ORDER BY created_at DESC, id ASC LIMIT $2 OFFSET $3`,
            params: ["PENDING", 20, 0],
        },
        {
            name: "trips.count_mine",
            sql: "SELECT count(*)::text AS total FROM trip WHERE carrier_id = $1",
            params: [carrier],
        },
        {
            name: "trips.list_mine",
            sql: `SELECT ${tripColumns} FROM trip WHERE carrier_id = $1 ORDER BY departure_at ASC, id ASC LIMIT $2 OFFSET $3`,
            params: [carrier, 20, 0],
        },
        {
            name: "auth.find_session",
            sql: "SELECT id_hash, user_id, expires_at FROM user_session WHERE id_hash = $1",
            params: [sessionHash],
        },
        {
            name: "auth.find_user_by_id",
            sql: "SELECT id, full_name, phone, password_hash, role, created_at FROM app_user WHERE id = $1",
            params: [passenger],
        },
    );

    const counts = await client.query(`SELECT
        (SELECT count(*)::integer FROM app_user) AS users,
        (SELECT count(*)::integer FROM trip) AS trips,
        (SELECT count(*)::integer FROM ticket) AS tickets,
        (SELECT count(*)::integer FROM carrier_application) AS applications,
        (SELECT count(*)::integer FROM user_session) AS sessions,
        (SELECT count(*)::integer FROM idempotency_record) AS idempotency_records`);
    const indexes = await client.query(`SELECT tablename, indexname, indexdef FROM pg_indexes
        WHERE schemaname = current_schema()
          AND tablename IN ('app_user', 'trip', 'ticket', 'carrier_application', 'user_session', 'idempotency_record')
        ORDER BY tablename, indexname`);
    const plans = [];
    for (const item of cases) {
        const result = await client.query(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${item.sql}`,
            item.params,
        );
        plans.push({ ...item, plan: result.rows[0]["QUERY PLAN"][0] });
    }

    const targets = await client.query(`SELECT t.id AS ticket_id, t.trip_id, tr.occupied_seats
        FROM ticket t JOIN trip tr ON tr.id = t.trip_id
        WHERE t.status = 'ACTIVE' AND tr.occupied_seats < tr.capacity ORDER BY t.id LIMIT 1`);
    const target = targets.rows[0];
    if (!target) throw new Error("No suitable active ticket for rollback EXPLAIN");
    const before = await client.query("SELECT status, cancelled_at FROM ticket WHERE id = $1", [
        target.ticket_id,
    ]);
    const writeCases = [
        {
            name: "bookings.cancel_ticket",
            sql: `UPDATE ticket SET status = 'CANCELLED', cancelled_at = $2 WHERE id = $1 AND status = 'ACTIVE'`,
            params: [target.ticket_id, departureFrom],
        },
        {
            name: "bookings.adjust_occupied_seats",
            sql: `UPDATE trip SET occupied_seats = occupied_seats + $2 WHERE id = $1 AND occupied_seats + $2 >= 0 AND occupied_seats + $2 <= capacity`,
            params: [target.trip_id, 1],
        },
    ];
    for (const item of writeCases) {
        await client.query("BEGIN");
        try {
            const result = await client.query(
                `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${item.sql}`,
                item.params,
            );
            if (result.rows[0]["QUERY PLAN"][0].Plan.Plans?.[0]?.["Actual Rows"] !== 1) {
                throw new Error(`Write EXPLAIN did not affect exactly one row: ${item.name}`);
            }
            plans.push({
                ...item,
                plan: result.rows[0]["QUERY PLAN"][0],
                transaction: "rolled back",
            });
        } finally {
            await client.query("ROLLBACK");
        }
    }
    const after = await client.query("SELECT status, cancelled_at FROM ticket WHERE id = $1", [
        target.ticket_id,
    ]);
    const tripAfter = await client.query("SELECT occupied_seats FROM trip WHERE id = $1", [
        target.trip_id,
    ]);
    if (
        JSON.stringify(before.rows) !== JSON.stringify(after.rows) ||
        tripAfter.rows[0]?.occupied_seats !== target.occupied_seats
    ) {
        throw new Error("Write EXPLAIN rollback verification failed");
    }
    return {
        database: identity.rows[0],
        rowCounts: counts.rows[0],
        indexes: indexes.rows,
        plans,
        rollbackVerified: true,
    };
}
