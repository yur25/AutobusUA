import http from "k6/http";
import { check, fail } from "k6";
import { performanceBaseUrl } from "./http-guard.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);
const sharedTripId = __ENV.PERF_SHARED_TRIP_ID;

export const options = {
    thresholds: loadThresholds,
    scenarios: {
        shared_trip_contention: {
            ...constantArrivalRate(300, "60s", 5, 5),
        },
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

function requireTicketId(response) {
    try {
        const ticketId = JSON.parse(response.body).id;
        if (typeof ticketId === "string") return ticketId;
    } catch {
        // The check below reports failed requests and their HTTP status.
    }
    fail(`Purchase response did not contain a ticket ID (HTTP ${response.status})`);
}

export default function () {
    const passengerSession = `performance-session-${__VU + 1}`;
    const runId = __ENV.PERF_RUN_ID || "untracked";
    const idempotencyKey = `perf-${runId}-${__VU}-${__ITER}-${Date.now()}`;
    const purchase = http.post(`${baseUrl}/api/v1/trips/${sharedTripId}/tickets`, null, {
        headers: {
            Cookie: `autobusua_session=${passengerSession}`,
            "Idempotency-Key": `${idempotencyKey}-purchase`,
        },
        tags: { endpoint: "tickets.purchase", profile: "shared-trip-contention" },
    });
    const purchased = check(purchase, {
        "shared-trip ticket purchase succeeds": (response) => response.status === 201,
    });
    if (!purchased) return;

    const ticketId = requireTicketId(purchase);
    const cancel = http.post(`${baseUrl}/api/v1/tickets/${ticketId}/cancel`, null, {
        headers: {
            Cookie: `autobusua_session=${passengerSession}`,
            "Idempotency-Key": `${idempotencyKey}-cancel`,
        },
        tags: { endpoint: "tickets.cancel", profile: "shared-trip-contention" },
    });
    check(cancel, {
        "shared-trip ticket cancellation succeeds": (response) => response.status === 200,
    });
}
