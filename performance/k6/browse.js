import http from "k6/http";
import { check } from "k6";
import { performanceBaseUrl } from "./http-guard.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);
const tripId = __ENV.PERF_TRIP_ID;
const passengerSession = __ENV.PERF_PASSENGER_SESSION;
const departureFrom = encodeURIComponent(new Date().toISOString());

export const options = {
    thresholds: loadThresholds,
    scenarios: {
        browse: {
            ...constantArrivalRate(60),
        },
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

export function browseIteration() {
    const choice = Math.random();
    let response;

    if (choice < 0.7) {
        const searchChoice = Math.random();
        const query =
            searchChoice < 0.5
                ? `origin=Kyiv&destination=Lviv&departureFrom=${departureFrom}`
                : searchChoice < 0.8
                  ? `departureFrom=${departureFrom}`
                  : "origin=Kyiv";
        response = http.get(`${baseUrl}/api/v1/trips?${query}&pageSize=20`, {
            tags: { endpoint: "trips.search" },
        });
        check(response, { "trip search succeeds": (result) => result.status === 200 });
    } else if (choice < 0.9) {
        response = http.get(`${baseUrl}/api/v1/trips/${tripId}`, {
            tags: { endpoint: "trips.detail" },
        });
        check(response, { "trip detail succeeds": (result) => result.status === 200 });
    } else {
        response = http.get(`${baseUrl}/api/v1/tickets/me?page=1&pageSize=20`, {
            headers: { Cookie: `autobusua_session=${passengerSession}` },
            tags: { endpoint: "tickets.mine" },
        });
        check(response, { "ticket list succeeds": (result) => result.status === 200 });
    }
}

export default function () {
    browseIteration();
}
