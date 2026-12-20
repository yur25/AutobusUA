const LOCAL_BASE_URL = "http://127.0.0.1:33001";
const ALLOWED_BASE_URLS = new Set(["http://app:10000", LOCAL_BASE_URL]);

export function performanceBaseUrl(value) {
    const baseUrl = value || LOCAL_BASE_URL;
    if (!ALLOWED_BASE_URLS.has(baseUrl)) {
        throw new Error(
            "Performance k6 scripts are restricted to the Compose app or local performance port",
        );
    }
    return baseUrl;
}
