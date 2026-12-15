import http from "k6/http";
import { check } from "k6";
import { performanceBaseUrl } from "./http-guard.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);
const passengerSession = __ENV.PERF_PASSENGER_SESSION;

export const options = {
    thresholds: loadThresholds,
    scenarios: {
        ticket_reads: {
            ...constantArrivalRate(120, "1m", 1, 2),
        },
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

export default function () {
    const pageChoice = Math.random();
    const page =
        pageChoice < 0.6
            ? "page=1&pageSize=20"
            : pageChoice < 0.8
              ? "page=2&pageSize=20"
              : "page=1&pageSize=100";
    const response = http.get(`${baseUrl}/api/v1/tickets/me?${page}`, {
        headers: { Cookie: `autobusua_session=${passengerSession}` },
        tags: { endpoint: "tickets.mine" },
    });
    check(response, { "ticket list succeeds": (result) => result.status === 200 });
}
