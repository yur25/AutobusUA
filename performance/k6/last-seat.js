import http from "k6/http";
import { check } from "k6";
import execution from "k6/execution";
import { performanceBaseUrl } from "./http-guard.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);
const tripId = __ENV.PERF_SHARED_TRIP_ID;
const expectedPurchase = http.expectedStatuses(201, 409);

export const options = {
    thresholds: loadThresholds,
    scenarios: {
        last_seat: {
            ...constantArrivalRate(60, "60s", 1, 1),
        },
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

export default function () {
    const key = `perf-${__ENV.PERF_RUN_ID}-${__ITER}`;
    const requests = Array.from({ length: 5 }, (_, index) => ({
        method: "POST",
        url: `${baseUrl}/api/v1/trips/${tripId}/tickets`,
        body: null,
        params: {
            headers: {
                Cookie: `autobusua_session=performance-session-${index + 2}`,
                "Idempotency-Key": `${key}-purchase-${index}`,
            },
            responseCallback: expectedPurchase,
            tags: { endpoint: "tickets.purchase", batch: String(__ITER) },
        },
    }));
    const purchases = http.batch(requests);
    const winners = purchases
        .map((response, index) => ({ response, index }))
        .filter(({ response }) => response.status === 201);
    const rejected = purchases.filter((response) => {
        if (response.status !== 409) return false;
        try {
            return response.json("message") === "No seats are available";
        } catch {
            return false;
        }
    });
    const valid = check(purchases, {
        "one seat sold and four requests rejected as full": () =>
            winners.length === 1 && rejected.length === 4,
    });
    if (!valid) {
        execution.test.abort(
            `Invalid last-seat result: ${purchases.map((r) => r.status).join(",")}`,
        );
    }

    const winner = winners[0];
    let ticketId;
    try {
        ticketId = winner.response.json("id");
    } catch {
        execution.test.abort("Winning purchase returned invalid JSON");
    }
    if (typeof ticketId !== "string") {
        execution.test.abort("Winning purchase did not return a ticket ID");
    }
    const cancellation = http.post(`${baseUrl}/api/v1/tickets/${ticketId}/cancel`, null, {
        headers: {
            Cookie: `autobusua_session=performance-session-${winner.index + 2}`,
            "Idempotency-Key": `${key}-cancel`,
        },
        tags: { endpoint: "tickets.cancel", batch: String(__ITER) },
    });
    if (
        !check(cancellation, { "winner ticket cancelled": (response) => response.status === 200 })
    ) {
        execution.test.abort(`Winner cancellation failed: HTTP ${cancellation.status}`);
    }
}
