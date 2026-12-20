import http from "k6/http";
import { check } from "k6";
import execution from "k6/execution";
import { performanceBaseUrl } from "./http-guard.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);
const trips = (__ENV.PERF_COMPARE_TRIP_IDS || "").split(",");
const mode = __ENV.PERF_COMPARE_MODE;
if (trips.length !== 5 || !["shared", "separate"].includes(mode)) {
    throw new Error("Booking comparison requires five fixture trips and a valid mode");
}

export const options = {
    thresholds: loadThresholds,
    scenarios: { booking_comparison: { ...constantArrivalRate(60, "60s", 1, 1) } },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

export default function () {
    const key = `perf-${__ENV.PERF_RUN_ID}-${__ITER}`;
    const requests = trips.map((trip, index) => ({
        method: "POST",
        url: `${baseUrl}/api/v1/trips/${mode === "shared" ? trips[0] : trip}/tickets`,
        body: null,
        params: {
            headers: {
                Cookie: `autobusua_session=performance-session-${index + 2}`,
                "Idempotency-Key": `${key}-purchase-${index}`,
            },
            tags: { endpoint: "tickets.purchase", batch: String(__ITER) },
        },
    }));
    const purchases = http.batch(requests);
    if (
        !check(purchases, {
            "five purchases succeed": (responses) => responses.every((r) => r.status === 201),
        })
    ) {
        execution.test.abort(`Purchase failed: ${purchases.map((r) => r.status).join(",")}`);
    }
    const cancellations = purchases.map((purchase, index) => {
        const ticketId = purchase.json("id");
        if (typeof ticketId !== "string") execution.test.abort("Purchase missing ticket ID");
        return {
            method: "POST",
            url: `${baseUrl}/api/v1/tickets/${ticketId}/cancel`,
            body: null,
            params: {
                headers: {
                    Cookie: `autobusua_session=performance-session-${index + 2}`,
                    "Idempotency-Key": `${key}-cancel-${index}`,
                },
                tags: { endpoint: "tickets.cancel", batch: String(__ITER) },
            },
        };
    });
    const responses = http.batch(cancellations);
    if (
        !check(responses, {
            "five cancellations succeed": (items) => items.every((r) => r.status === 200),
        })
    ) {
        execution.test.abort(`Cancellation failed: ${responses.map((r) => r.status).join(",")}`);
    }
}
