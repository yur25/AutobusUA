import http from "k6/http";
import { check } from "k6";
import { performanceBaseUrl } from "./http-guard.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);
const passengerSession = __ENV.PERF_PASSENGER_SESSION;
const carrierSession = __ENV.PERF_CARRIER_SESSION;

export const options = {
    thresholds: loadThresholds,
    scenarios: {
        protected_reads: {
            ...constantArrivalRate(30),
        },
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

export default function () {
    const choice = Math.random();
    const pageChoice = Math.random();
    const page =
        pageChoice < 0.6
            ? "page=1&pageSize=20"
            : pageChoice < 0.8
              ? "page=2&pageSize=20"
              : "page=1&pageSize=100";
    let response;

    if (choice < 0.5) {
        response = http.get(`${baseUrl}/api/v1/tickets/me?${page}`, {
            headers: { Cookie: `autobusua_session=${passengerSession}` },
            tags: { endpoint: "tickets.mine" },
        });
        check(response, { "ticket list succeeds": (result) => result.status === 200 });
    } else if (choice < 0.8) {
        response = http.get(`${baseUrl}/api/v1/trips/mine?${page}`, {
            headers: { Cookie: `autobusua_session=${carrierSession}` },
            tags: { endpoint: "trips.mine" },
        });
        check(response, { "carrier trip list succeeds": (result) => result.status === 200 });
    } else {
        response = http.get(`${baseUrl}/api/v1/carrier-applications/me?${page}`, {
            headers: { Cookie: `autobusua_session=${passengerSession}` },
            tags: { endpoint: "applications.mine" },
        });
        check(response, { "application list succeeds": (result) => result.status === 200 });
    }
}
