export type BookingErrorCode = "bad-request" | "not-found" | "forbidden" | "conflict";

export class BookingError extends Error {
    constructor(
        readonly code: BookingErrorCode,
        message: string,
    ) {
        super(message);
        this.name = "BookingError";
    }
}
