import { Buffer } from "node:buffer";
import console from "node:console";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import {
    PERFORMANCE_DATABASE_URL,
    assertSafePerformanceDatabaseUrl,
    performancePhone,
    performanceUuid,
} from "./guard.mjs";

export const PERFORMANCE_PASSWORD = "Perf-Only-Password-123!";

const DATASETS = {
    smoke: {
        users: 4,
        trips: 2,
        tickets: 2,
        applications: 1,
        sessions: 2,
        idempotencyRecords: 2,
    },
    pilot: {
        users: 200,
        trips: 200,
        tickets: 1_000,
        applications: 20,
        sessions: 100,
        idempotencyRecords: 200,
    },
    medium: {
        users: 1_000,
        trips: 1_000,
        tickets: 5_000,
        applications: 100,
        sessions: 500,
        idempotencyRecords: 1_000,
    },
    large: {
        users: 5_000,
        trips: 5_000,
        tickets: 25_000,
        applications: 500,
        sessions: 2_500,
        idempotencyRecords: 5_000,
    },
    full: {
        users: 20_000,
        trips: 20_000,
        tickets: 100_000,
        applications: 2_000,
        sessions: 10_000,
        idempotencyRecords: 20_000,
    },
};

const CITIES = ["Kyiv", "Lviv", "Odesa", "Dnipro", "Kharkiv", "Poltava", "Vinnytsia"];
const POPULAR_ROUTES = [
    ["Kyiv", "Lviv"],
    ["Kyiv", "Odesa"],
    ["Lviv", "Kyiv"],
    ["Kyiv", "Dnipro"],
];
const SESSION_VALUES = {
    passenger: "perf-passenger-session-0",
    carrier: "perf-carrier-session-0",
};

function hash(value) {
    return createHash("sha256").update(value).digest("hex");
}

function utcTimestamp(anchor, offsetDays) {
    return new Date(anchor.getTime() + offsetDays * 86_400_000).toISOString();
}

function routeForTrip(index) {
    if (index % 10 < 8) {
        return POPULAR_ROUTES[Math.floor(index / 10) % POPULAR_ROUTES.length];
    }

    const originIndex = Math.floor(index / 10) % CITIES.length;
    const destinationOffset = 1 + (Math.floor(index / 70) % (CITIES.length - 1));
    return [CITIES[originIndex], CITIES[(originIndex + destinationOffset) % CITIES.length]];
}

async function insertUsers(client, counts, anchor, passwordHash) {
    const carrierCount = Math.max(1, Math.floor(counts.users * 0.05));
    const ids = [];
    const names = [];
    const phones = [];
    const hashes = [];
    const roles = [];
    const createdAt = [];

    for (let index = 0; index < counts.users; index += 1) {
        ids.push(performanceUuid(1, index));
        names.push(`Performance User ${index}`);
        phones.push(performancePhone(index));
        hashes.push(passwordHash);
        roles.push(index === 0 ? "ADMIN" : index <= carrierCount ? "CARRIER" : "PASSENGER");
        createdAt.push(utcTimestamp(anchor, -(index % 365)));
    }

    await client.query(
        `INSERT INTO app_user (id, full_name, phone, password_hash, role, created_at)
         SELECT * FROM unnest(
             $1::uuid[], $2::varchar[], $3::varchar[], $4::text[],
             $5::text[], $6::timestamptz[]
         )`,
        [ids, names, phones, hashes, roles, createdAt],
    );
    return carrierCount;
}

async function insertTrips(client, counts, carrierCount, anchor) {
    const ids = [];
    const carrierIds = [];
    const origins = [];
    const destinations = [];
    const departures = [];
    const arrivals = [];
    const prices = [];
    const capacities = [];
    const createdAt = [];
    const popularCarrierCount = Math.max(1, Math.floor(carrierCount * 0.1));

    for (let index = 0; index < counts.trips; index += 1) {
        const [origin, destination] = routeForTrip(index);
        const isFuture = index % 5 !== 0;
        const offset = isFuture ? 1 + (index % 180) : -(1 + (index % 180));
        const departure = utcTimestamp(anchor, offset);
        const carrierOffset =
            carrierCount === popularCarrierCount
                ? Math.floor(index / 10) % carrierCount
                : index % 10 < 8
                  ? Math.floor(index / 10) % popularCarrierCount
                  : popularCarrierCount +
                    (Math.floor(index / 10) % (carrierCount - popularCarrierCount));

        ids.push(performanceUuid(2, index));
        carrierIds.push(performanceUuid(1, 1 + carrierOffset));
        origins.push(origin);
        destinations.push(destination);
        departures.push(departure);
        arrivals.push(utcTimestamp(new Date(departure), 0.1));
        prices.push(`${300 + (index % 700)}.00`);
        capacities.push(40);
        createdAt.push(utcTimestamp(anchor, -(index % 180)));
    }

    await client.query(
        `INSERT INTO trip
            (id, carrier_id, origin, destination, departure_at, arrival_at,
             price, capacity, occupied_seats, created_at)
         SELECT id, carrier_id, origin, destination, departure_at, arrival_at,
                price, capacity, 0, created_at
         FROM unnest(
             $1::uuid[], $2::uuid[], $3::varchar[], $4::varchar[],
             $5::timestamptz[], $6::timestamptz[], $7::numeric[],
             $8::integer[], $9::timestamptz[]
         ) AS trips(id, carrier_id, origin, destination, departure_at,
                    arrival_at, price, capacity, created_at)`,
        [
            ids,
            carrierIds,
            origins,
            destinations,
            departures,
            arrivals,
            prices,
            capacities,
            createdAt,
        ],
    );
}

async function insertTickets(client, counts, carrierCount, anchor) {
    const passengerStart = carrierCount + 1;
    const passengerCount = counts.users - passengerStart;
    const ids = [];
    const passengerIds = [];
    const tripIds = [];
    const prices = [];
    const statuses = [];
    const purchasedAt = [];
    const cancelledAt = [];
    const tripCycles = new Array(counts.trips).fill(0);
    const popularTripCount = Math.max(1, Math.floor(counts.trips * 0.2));
    const lessPopularTripCount = counts.trips - popularTripCount;

    for (let index = 0; index < counts.tickets; index += 1) {
        const isCancelled = index % 10 === 0;
        let tripIndex;
        if (counts.tickets <= 100 || lessPopularTripCount === 0) {
            tripIndex = index % counts.trips;
        } else if (index % 10 < 7) {
            const popularOrdinal = Math.floor(index / 10) * 7 + (index % 10);
            tripIndex = popularOrdinal % popularTripCount;
        } else {
            const lessPopularOrdinal = Math.floor(index / 10) * 3 + (index % 10) - 7;
            tripIndex = popularTripCount + (lessPopularOrdinal % lessPopularTripCount);
        }
        const ticketCycle = tripCycles[tripIndex];
        tripCycles[tripIndex] += 1;
        const passengerIndex =
            passengerStart + ((tripIndex + ticketCycle * 1_001) % passengerCount);
        ids.push(performanceUuid(3, index));
        passengerIds.push(performanceUuid(1, passengerIndex));
        tripIds.push(performanceUuid(2, tripIndex));
        prices.push(`${300 + (tripIndex % 700)}.00`);
        statuses.push(isCancelled ? "CANCELLED" : "ACTIVE");
        purchasedAt.push(utcTimestamp(anchor, -(index % 730)));
        cancelledAt.push(isCancelled ? utcTimestamp(anchor, -(index % 100)) : null);
    }

    await client.query(
        `INSERT INTO ticket
            (id, passenger_id, trip_id, price, status, purchased_at, cancelled_at)
         SELECT * FROM unnest(
             $1::uuid[], $2::uuid[], $3::uuid[], $4::numeric[],
             $5::text[], $6::timestamptz[], $7::timestamptz[]
         )`,
        [ids, passengerIds, tripIds, prices, statuses, purchasedAt, cancelledAt],
    );
    await client.query(
        `UPDATE trip AS target
         SET occupied_seats = counts.active_count
         FROM (
             SELECT trip_id, count(*)::integer AS active_count
             FROM ticket WHERE status = 'ACTIVE' GROUP BY trip_id
         ) AS counts
         WHERE target.id = counts.trip_id`,
    );
}

async function insertApplications(client, counts, carrierCount, anchor) {
    const ids = [];
    const applicantIds = [];
    const names = [];
    const phones = [];
    const statuses = [];
    const reviewers = [];
    const createdAt = [];
    const reviewedAt = [];
    const applicantsCount = Math.max(1, Math.ceil(counts.applications / 2));

    for (let index = 0; index < counts.applications; index += 1) {
        const applicantIndex = carrierCount + 1 + (index % applicantsCount);
        const isFirstApplication = index < applicantsCount;
        const status =
            isFirstApplication && index % 10 === 0
                ? "PENDING"
                : index % 5 === 0
                  ? "REJECTED"
                  : "VERIFIED";
        ids.push(performanceUuid(4, index));
        applicantIds.push(performanceUuid(1, applicantIndex));
        names.push(`Performance Applicant ${index}`);
        phones.push(performancePhone(applicantIndex));
        statuses.push(status);
        reviewers.push(status === "PENDING" ? null : performanceUuid(1, 0));
        createdAt.push(utcTimestamp(anchor, -(index % 730)));
        reviewedAt.push(status === "PENDING" ? null : utcTimestamp(anchor, -(index % 365)));
    }

    const reasons = statuses.map((status, index) =>
        status === "REJECTED" ? `Synthetic rejection ${index}` : null,
    );
    await client.query(
        `INSERT INTO carrier_application
            (id, applicant_id, full_name, phone, status, reviewed_by,
             rejection_reason, created_at, reviewed_at)
         SELECT * FROM unnest(
             $1::uuid[], $2::uuid[], $3::varchar[], $4::varchar[],
             $5::text[], $6::uuid[], $7::varchar[], $8::timestamptz[],
             $9::timestamptz[]
         )`,
        [ids, applicantIds, names, phones, statuses, reviewers, reasons, createdAt, reviewedAt],
    );
    await client.query(
        `UPDATE app_user AS target
         SET role = 'CARRIER'
         FROM carrier_application AS application
         WHERE target.id = application.applicant_id
           AND application.status = 'VERIFIED'`,
    );
}

async function insertSessions(client, counts, carrierCount, anchor) {
    const hashes = [];
    const userIds = [];
    const expiresAt = [];
    const createdAt = [];

    for (let index = 0; index < counts.sessions; index += 1) {
        const passengerCount = counts.users - carrierCount - 1;
        const ownerIndex =
            index === 0
                ? carrierCount + 1
                : index === 1
                  ? 1
                  : carrierCount + 1 + ((index - 2) % passengerCount);
        const rawId =
            index === 0
                ? SESSION_VALUES.passenger
                : index === 1
                  ? SESSION_VALUES.carrier
                  : `performance-session-${index}`;
        hashes.push(hash(rawId));
        userIds.push(performanceUuid(1, ownerIndex));
        expiresAt.push(utcTimestamp(anchor, 365));
        createdAt.push(utcTimestamp(anchor, -(index % 365)));
    }

    await client.query(
        `INSERT INTO user_session (id_hash, user_id, expires_at, created_at)
         SELECT * FROM unnest(
             $1::char(64)[], $2::uuid[], $3::timestamptz[], $4::timestamptz[]
         )`,
        [hashes, userIds, expiresAt, createdAt],
    );
}

async function insertIdempotencyRecords(client, counts, anchor) {
    const ids = [];
    const userIds = [];
    const operations = [];
    const keyHashes = [];
    const requestHashes = [];
    const statuses = [];
    const responseStatuses = [];
    const responseBodies = [];
    const resourceIds = [];
    const createdAt = [];
    const completedAt = [];
    const expiresAt = [];

    for (let index = 0; index < counts.idempotencyRecords; index += 1) {
        ids.push(performanceUuid(5, index));
        userIds.push(performanceUuid(1, index % counts.users));
        operations.push(`performance.seed.${index}`);
        keyHashes.push(hash(`performance-key-${index}`));
        requestHashes.push(hash(`performance-request-${index}`));
        statuses.push("COMPLETED");
        responseStatuses.push(200);
        responseBodies.push(JSON.stringify({ seeded: true }));
        resourceIds.push(null);
        createdAt.push(utcTimestamp(anchor, -(index % 100)));
        completedAt.push(utcTimestamp(anchor, -(index % 100)));
        expiresAt.push(utcTimestamp(anchor, 365));
    }

    await client.query(
        `INSERT INTO idempotency_record
            (id, user_id, operation, key_hash, request_hash, status,
             response_status, response_body, resource_id, created_at,
             completed_at, expires_at)
         SELECT * FROM unnest(
             $1::uuid[], $2::uuid[], $3::varchar[], $4::char(64)[],
             $5::char(64)[], $6::text[], $7::integer[], $8::jsonb[],
             $9::uuid[], $10::timestamptz[], $11::timestamptz[],
             $12::timestamptz[]
         )`,
        [
            ids,
            userIds,
            operations,
            keyHashes,
            requestHashes,
            statuses,
            responseStatuses,
            responseBodies,
            resourceIds,
            createdAt,
            completedAt,
            expiresAt,
        ],
    );
}

export async function seedPerformanceDatabase(
    client,
    { dataset = "smoke", anchor: anchorValue = new Date().toISOString() } = {},
) {
    const counts = DATASETS[dataset];
    if (!counts) {
        throw new Error(`Unknown performance dataset "${dataset}"`);
    }

    const anchor = new Date(anchorValue);
    if (!Number.isFinite(anchor.getTime())) {
        throw new Error("Performance dataset anchor must be a valid ISO timestamp");
    }

    const [{ database_name: databaseName }] = (
        await client.query("SELECT current_database() AS database_name")
    ).rows;
    if (databaseName !== "autobusua_perf") {
        throw new Error("Refusing to seed a database other than autobusua_perf");
    }

    const argon2 = await import("argon2");
    const passwordHash = await argon2.hash(PERFORMANCE_PASSWORD, {
        type: argon2.argon2id,
        salt: Buffer.from("autobusua-perf-v1"),
    });

    await client.query("BEGIN");
    try {
        await client.query(
            `TRUNCATE TABLE
                idempotency_record, user_session, ticket, trip,
                carrier_application, app_user`,
        );
        const carrierCount = await insertUsers(client, counts, anchor, passwordHash);
        await insertTrips(client, counts, carrierCount, anchor);
        await insertTickets(client, counts, carrierCount, anchor);
        await insertApplications(client, counts, carrierCount, anchor);
        await insertSessions(client, counts, carrierCount, anchor);
        await insertIdempotencyRecords(client, counts, anchor);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    }

    await client.query("ANALYZE app_user");
    await client.query("ANALYZE carrier_application");
    await client.query("ANALYZE trip");
    await client.query("ANALYZE ticket");
    await client.query("ANALYZE user_session");
    await client.query("ANALYZE idempotency_record");

    const rowCountTables = {
        users: "app_user",
        trips: "trip",
        tickets: "ticket",
        applications: "carrier_application",
        sessions: "user_session",
        idempotencyRecords: "idempotency_record",
    };
    const rowCounts = {};
    for (const [name, table] of Object.entries(rowCountTables)) {
        const { rows } = await client.query(`SELECT count(*)::integer AS count FROM ${table}`);
        rowCounts[name] = rows[0].count;
        if (rowCounts[name] !== counts[name]) {
            throw new Error(
                `Seeded ${table} row count ${rowCounts[name]} does not match expected ${counts[name]}`,
            );
        }
    }

    return {
        dataset,
        anchor: anchor.toISOString(),
        counts,
        rowCounts,
        carrierCount: Math.max(1, Math.floor(counts.users * 0.05)),
        passengerPhone: performancePhone(Math.max(1, Math.floor(counts.users * 0.05)) + 1),
        carrierPhone: performancePhone(1),
        passengerSession: SESSION_VALUES.passenger,
        carrierSession: SESSION_VALUES.carrier,
        workloadTripId: performanceUuid(2, 1),
    };
}

async function main() {
    assertSafePerformanceDatabaseUrl(PERFORMANCE_DATABASE_URL);
    const dataset = process.argv[2] ?? "smoke";
    const client = new Client({
        connectionString: PERFORMANCE_DATABASE_URL,
        application_name: "autobusua-performance-seed",
        connectionTimeoutMillis: 3_000,
    });
    try {
        await client.connect();
        const result = await seedPerformanceDatabase(client, { dataset });
        console.info(JSON.stringify(result, null, 2));
    } finally {
        await client.end();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : "Performance seed failed");
        process.exitCode = 1;
    });
}
