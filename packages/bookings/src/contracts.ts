export type BookingUserRole = "PASSENGER" | "CARRIER" | "ADMIN";
export type BookingTicketStatus = "ACTIVE" | "CANCELLED";

export interface BookingActor {
    id: string;
    role: BookingUserRole;
}

export interface BookingTrip {
    id: string;
    carrierId: string;
    origin: string;
    destination: string;
    departureAt: string;
    arrivalAt: string;
    price: string;
    capacity: number;
    occupiedSeats: number;
    createdAt: string;
}

export interface BookingTicket {
    id: string;
    passengerId: string;
    tripId: string;
    price: string;
    status: BookingTicketStatus;
    purchasedAt: string;
    cancelledAt: string | null;
}

export type BookingTicketWithTrip = BookingTicket & { trip: BookingTrip };

export interface BookingPageQuery {
    status?: BookingTicketStatus;
    page?: number;
    pageSize?: number;
}

export interface BookingPage<T> {
    items: T[];
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
}

export interface BookingTransaction {
    findTripForUpdate(id: string): Promise<BookingTrip | undefined>;
    findTicketForUpdate(id: string): Promise<BookingTicket | undefined>;
    findTicketWithTrip(id: string): Promise<BookingTicketWithTrip | undefined>;
    findActiveTicket(passengerId: string, tripId: string): Promise<BookingTicket | undefined>;
    createTicket(ticket: BookingTicket): Promise<void>;
    cancelTicket(id: string, cancelledAt: string): Promise<void>;
    adjustOccupiedSeats(tripId: string, delta: number): Promise<void>;
}

export interface BookingsReadRepository {
    findTicket(id: string): Promise<BookingTicket | undefined>;
    findTicketWithTrip(id: string): Promise<BookingTicketWithTrip | undefined>;
    /** The count and page must be read from one consistent snapshot. */
    listTickets(
        passengerId: string,
        query: BookingPageQuery,
    ): Promise<BookingPage<BookingTicketWithTrip>>;
}

export interface IdempotentOperation<T> {
    userId: string;
    operation: string;
    key: string | undefined;
    request: unknown;
    action(transaction: BookingTransaction): Promise<{ value: T; statusCode: number }>;
}

export interface IdempotentOperationResult<T> {
    value: T;
    statusCode: number;
    replayed: boolean;
}

export interface BookingUnitOfWork {
    executeIdempotently<T>(
        operation: IdempotentOperation<T>,
    ): Promise<IdempotentOperationResult<T>>;
}

export interface BookingClock {
    now(): Date;
}

export interface BookingIdGenerator {
    next(): string;
}

export interface BookingLogger {
    log(event: string, details: Record<string, unknown>): void;
}

export interface BookingsDependencies {
    repository: BookingsReadRepository;
    unitOfWork: BookingUnitOfWork;
    clock: BookingClock;
    ids: BookingIdGenerator;
    logger?: BookingLogger;
}
