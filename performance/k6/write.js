import http from "k6/http";
import { check, fail } from "k6";
import { performanceBaseUrl } from "./http-guard.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);

export const options = {
    thresholds: loadThresholds,
    scenarios: {
        ticket_write_flow: {
            ...constantArrivalRate(6),
        },
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

function requireTicketId(response) {
    try {
        const ticketId = JSON.parse(response.body).id;
        if (typeof ticketId === "string") return ticketId;
    } catch {
        // The caller reports the response status and body through the check below.
    }
    fail(`Purchase response did not contain a ticket ID (HTTP ${response.status})`);
}

export default function () {
    const tripIndex = __VU + Math.floor((__VU - 1) / 4);
    const tripId = `00000000-0000-4000-8000-${(0x200000000 + tripIndex).toString(16).padStart(12, "0")}`;
    const passengerSession = `performance-session-${__VU + 1}`;
    const runId = __ENV.PERF_RUN_ID || "untracked";
    const idempotencyKey = `perf-${runId}-${__VU}-${__ITER}-${Date.now()}`;
    const headers = {
        Cookie: `autobusua_session=${passengerSession}`,
        "Idempotency-Key": `${idempotencyKey}-purchase`,
    };
    const purchase = http.post(`${baseUrl}/api/v1/trips/${tripId}/tickets`, null, {
        headers,
        tags: { endpoint: "tickets.purchase" },
    });
    const purchased = check(purchase, {
        "ticket purchase succeeds": (response) => response.status === 201,
    });
    if (!purchased) return;

    const ticketId = requireTicketId(purchase);
    const cancel = http.post(`${baseUrl}/api/v1/tickets/${ticketId}/cancel`, null, {
        headers: {
            Cookie: `autobusua_session=${passengerSession}`,
            "Idempotency-Key": `${idempotencyKey}-cancel`,
        },
        tags: { endpoint: "tickets.cancel" },
    });
    check(cancel, { "ticket cancellation succeeds": (response) => response.status === 200 });
}
