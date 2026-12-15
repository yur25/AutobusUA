import { createHash } from "node:crypto";

export async function selectContentionFixture(client) {
    const hashes = Array.from({ length: 5 }, (_, index) =>
        createHash("sha256")
            .update(`performance-session-${index + 2}`)
            .digest("hex"),
    );
    const sessions = await client.query(
        `SELECT count(*)::integer AS session_count,
                count(DISTINCT s.user_id)::integer AS user_count
         FROM user_session s
         JOIN app_user u ON u.id = s.user_id
         WHERE s.id_hash = ANY($1::char(64)[])
           AND s.expires_at > now()
           AND u.role IN ('PASSENGER', 'CARRIER')`,
        [hashes],
    );
    if (sessions.rows[0]?.session_count !== 5 || sessions.rows[0]?.user_count !== 5) {
        throw new Error("Contention requires five distinct valid passenger sessions");
    }

    const trips = await client.query(
        `SELECT tr.id, tr.capacity, tr.occupied_seats
         FROM trip tr
         WHERE tr.departure_at > now()
           AND tr.capacity - tr.occupied_seats >= 5
           AND NOT EXISTS (
               SELECT 1 FROM ticket t
               JOIN user_session s ON s.user_id = t.passenger_id
               WHERE s.id_hash = ANY($1::char(64)[])
                 AND t.trip_id = tr.id AND t.status = 'ACTIVE'
           )
         ORDER BY tr.id
         LIMIT 1`,
        [hashes],
    );
    const trip = trips.rows[0];
    if (!trip) {
        throw new Error("No future contention trip has five free seats and conflict-free sessions");
    }
    return {
        sharedTripId: trip.id,
        capacity: trip.capacity,
        occupiedSeats: trip.occupied_seats,
        sessionCount: 5,
    };
}

export async function reserveLastSeat(client, fixture) {
    const { rows } = await client.query(
        `UPDATE trip tr
         SET capacity = tr.occupied_seats + 1
         WHERE tr.id = $1 AND tr.capacity = $2 AND tr.occupied_seats = $3
           AND tr.occupied_seats = (
               SELECT count(*) FROM ticket t WHERE t.trip_id = tr.id AND t.status = 'ACTIVE'
           )
         RETURNING tr.capacity, tr.occupied_seats`,
        [fixture.sharedTripId, fixture.capacity, fixture.occupiedSeats],
    );
    if (rows.length !== 1 || rows[0].capacity !== rows[0].occupied_seats + 1) {
        throw new Error("Cannot establish a consistent one-seat contention fixture");
    }
    return { ...fixture, originalCapacity: fixture.capacity, capacity: rows[0].capacity };
}

export async function verifyLastSeat(client, fixture) {
    const { rows } = await client.query(
        `SELECT tr.capacity, tr.occupied_seats,
                (SELECT count(*)::integer FROM ticket t
                 WHERE t.trip_id = tr.id AND t.status = 'ACTIVE') AS active_tickets
         FROM trip tr WHERE tr.id = $1`,
        [fixture.sharedTripId],
    );
    const state = rows[0];
    if (
        !state ||
        state.capacity !== fixture.capacity ||
        state.occupied_seats !== fixture.occupiedSeats ||
        state.active_tickets !== fixture.occupiedSeats
    ) {
        throw new Error("Last-seat contention did not restore the initial seat and ticket state");
    }

    return state;
}

export async function selectComparisonTrips(client) {
    const initial = await selectContentionFixture(client);
    const hashes = Array.from({ length: 5 }, (_, index) =>
        createHash("sha256")
            .update(`performance-session-${index + 2}`)
            .digest("hex"),
    );
    const { rows } = await client.query(
        `SELECT tr.id, tr.capacity, tr.occupied_seats
             FROM trip tr
             WHERE tr.departure_at > now() AND tr.capacity - tr.occupied_seats >= 5
               AND tr.occupied_seats = (SELECT count(*) FROM ticket t
                   WHERE t.trip_id = tr.id AND t.status = 'ACTIVE')
               AND NOT EXISTS (SELECT 1 FROM ticket t JOIN user_session s ON s.user_id = t.passenger_id
                   WHERE s.id_hash = ANY($1::char(64)[]) AND t.trip_id = tr.id AND t.status = 'ACTIVE')
             ORDER BY tr.id LIMIT 5`,
        [hashes],
    );
    if (rows.length !== 5 || rows[0].id !== initial.sharedTripId) {
        throw new Error("Cannot establish five consistent conflict-free comparison trips");
    }
    return rows.map((row) => ({
        sharedTripId: row.id,
        capacity: row.capacity,
        occupiedSeats: row.occupied_seats,
    }));
}
