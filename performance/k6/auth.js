import http from "k6/http";
import { check } from "k6";
import { performanceBaseUrl } from "./http-guard.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

const baseUrl = performanceBaseUrl(__ENV.BASE_URL);
const phone = __ENV.PERF_PASSENGER_PHONE;
const password = __ENV.PERF_PASSWORD;

export const options = {
    thresholds: loadThresholds,
    scenarios: {
        authentication: {
            ...constantArrivalRate(12),
        },
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

export default function () {
    const response = http.post(
        `${baseUrl}/api/v1/auth/login`,
        JSON.stringify({ phone, password }),
        {
            headers: { "Content-Type": "application/json" },
            tags: { endpoint: "auth.login" },
        },
    );
    check(response, { "login succeeds": (result) => result.status === 200 });
}
