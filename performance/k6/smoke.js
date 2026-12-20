import http from "k6/http";
import { check } from "k6";
import { performanceBaseUrl } from "./http-guard.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);

export const options = {
    vus: 1,
    iterations: 1,
    thresholds: {
        checks: ["rate==1"],
        http_req_failed: ["rate==0"],
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

export default function () {
    const health = http.get(`${baseUrl}/health`, { tags: { endpoint: "health" } });
    check(health, { "health is ready": (response) => response.status === 200 });

    const readiness = http.get(`${baseUrl}/health/ready`, {
        tags: { endpoint: "readiness" },
    });
    check(readiness, { "database is ready": (response) => response.status === 200 });

    const version = http.get(`${baseUrl}/version`, { tags: { endpoint: "version" } });
    check(version, {
        "version returns a build SHA": (response) => {
            if (response.status !== 200) return false;
            try {
                return /^[\da-f]{40,64}$/i.test(JSON.parse(response.body).commit);
            } catch {
                return false;
            }
        },
    });

    const trips = http.get(`${baseUrl}/api/v1/trips?page=1&pageSize=1`, {
        tags: { endpoint: "trips.search" },
    });
    check(trips, { "trip search succeeds": (response) => response.status === 200 });

    const trip = http.get(`${baseUrl}/api/v1/trips/${__ENV.PERF_TRIP_ID}`, {
        tags: { endpoint: "trips.detail" },
    });
    check(trip, { "trip detail succeeds": (response) => response.status === 200 });

    const tickets = http.get(`${baseUrl}/api/v1/tickets/me?page=1&pageSize=1`, {
        headers: { Cookie: `autobusua_session=${__ENV.PERF_PASSENGER_SESSION}` },
        tags: { endpoint: "tickets.mine" },
    });
    check(tickets, {
        "authenticated ticket list succeeds": (response) => response.status === 200,
    });
}
