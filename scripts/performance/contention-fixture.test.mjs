import { describe, expect, it, vi } from "vitest";
import {
    reserveLastSeat,
    selectComparisonTrips,
    selectContentionFixture,
    verifyLastSeat,
} from "./contention-fixture.mjs";

describe("contention fixture", () => {
    it("requires five consistent trips for the comparison", async () => {
        const client = {
            query: vi
                .fn()
                .mockResolvedValueOnce({ rows: [{ session_count: 5, user_count: 5 }] })
                .mockResolvedValueOnce({
                    rows: [{ id: "trip-1", capacity: 40, occupied_seats: 12 }],
                })
                .mockResolvedValueOnce({
                    rows: Array.from({ length: 5 }, (_, i) => ({
                        id: `trip-${i + 1}`,
                        capacity: 40,
                        occupied_seats: 12,
                    })),
                }),
        };
        expect(await selectComparisonTrips(client)).toHaveLength(5);
        client.query
            .mockReset()
            .mockResolvedValueOnce({ rows: [{ session_count: 5, user_count: 5 }] })
            .mockResolvedValueOnce({ rows: [{ id: "trip-1", capacity: 40, occupied_seats: 12 }] })
            .mockResolvedValueOnce({ rows: [] });
        await expect(selectComparisonTrips(client)).rejects.toThrow("five consistent");
    });

    it("requires five distinct sessions and returns a conflict-free trip", async () => {
        const client = {
            query: vi
                .fn()
                .mockResolvedValueOnce({ rows: [{ session_count: 5, user_count: 5 }] })
                .mockResolvedValueOnce({
                    rows: [{ id: "trip-id", capacity: 40, occupied_seats: 12 }],
                }),
        };
        expect(await selectContentionFixture(client)).toEqual({
            sharedTripId: "trip-id",
            capacity: 40,
            occupiedSeats: 12,
            sessionCount: 5,
        });
        expect(client.query.mock.calls[0][1][0]).toHaveLength(5);
        expect(client.query.mock.calls[1][1]).toEqual(client.query.mock.calls[0][1]);
    });

    it("rejects missing or duplicate sessions and unavailable trips", async () => {
        const missing = {
            query: vi.fn().mockResolvedValue({ rows: [{ session_count: 5, user_count: 4 }] }),
        };
        await expect(selectContentionFixture(missing)).rejects.toThrow("five distinct");
        const noTrip = {
            query: vi
                .fn()
                .mockResolvedValueOnce({ rows: [{ session_count: 5, user_count: 5 }] })
                .mockResolvedValueOnce({ rows: [] }),
        };
        await expect(selectContentionFixture(noTrip)).rejects.toThrow("No future contention trip");
    });

    it("reserves one seat and verifies the original ticket count after cancellation", async () => {
        const fixture = {
            sharedTripId: "trip-id",
            capacity: 40,
            occupiedSeats: 12,
            sessionCount: 5,
        };
        const client = {
            query: vi
                .fn()
                .mockResolvedValueOnce({ rows: [{ capacity: 13, occupied_seats: 12 }] })
                .mockResolvedValueOnce({
                    rows: [{ capacity: 13, occupied_seats: 12, active_tickets: 12 }],
                }),
        };
        const reserved = await reserveLastSeat(client, fixture);
        expect(reserved).toMatchObject({ capacity: 13, originalCapacity: 40 });
        await expect(verifyLastSeat(client, reserved)).resolves.toMatchObject({
            active_tickets: 12,
        });
    });

    it("rejects inconsistent seat preparation or post-run state", async () => {
        const fixture = { sharedTripId: "trip-id", capacity: 13, occupiedSeats: 12 };
        await expect(
            reserveLastSeat({ query: vi.fn().mockResolvedValue({ rows: [] }) }, fixture),
        ).rejects.toThrow("consistent one-seat");
        await expect(
            verifyLastSeat(
                {
                    query: vi.fn().mockResolvedValue({
                        rows: [{ capacity: 13, occupied_seats: 13, active_tickets: 13 }],
                    }),
                },
                fixture,
            ),
        ).rejects.toThrow("did not restore");
    });
});
