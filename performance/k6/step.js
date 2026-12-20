import { browseIteration } from "./browse.js";
import { constantArrivalRate, loadThresholds } from "./load-options.js";

export const options = {
    thresholds: loadThresholds,
    scenarios: {
        bounded_browse_step: {
            ...constantArrivalRate(30, "60s"),
        },
    },
    summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

export default function () {
    browseIteration();
}
