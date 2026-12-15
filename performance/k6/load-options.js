export const loadThresholds = {
    checks: [{ threshold: "rate==1", abortOnFail: true }],
    http_req_failed: [{ threshold: "rate==0", abortOnFail: true }],
    dropped_iterations: [{ threshold: "count==0", abortOnFail: true }],
    http_req_duration: [{ threshold: "p(95)<2000", abortOnFail: true, delayAbortEval: "10s" }],
};

export function constantArrivalRate(
    defaultRatePerMinute,
    defaultDuration = "3m",
    defaultPreAllocatedVUs = 1,
    defaultMaxVUs = 2,
) {
    const rate = Number(__ENV.PERF_RATE_PER_MINUTE || defaultRatePerMinute);
    const preAllocatedVUs = Number(__ENV.PERF_PREALLOCATED_VUS || defaultPreAllocatedVUs);
    const maxVUs = Number(__ENV.PERF_MAX_VUS || defaultMaxVUs);

    if (!Number.isInteger(rate) || rate < 1) {
        throw new Error("PERF_RATE_PER_MINUTE must be a positive integer");
    }
    if (
        !Number.isInteger(preAllocatedVUs) ||
        !Number.isInteger(maxVUs) ||
        preAllocatedVUs < 1 ||
        maxVUs < preAllocatedVUs
    ) {
        throw new Error(
            "Performance VU limits must be positive integers with maxVUs >= preAllocatedVUs",
        );
    }

    return {
        executor: "constant-arrival-rate",
        rate,
        timeUnit: "1m",
        duration: __ENV.PERF_DURATION || defaultDuration,
        preAllocatedVUs,
        maxVUs,
        gracefulStop: "5s",
    };
}
