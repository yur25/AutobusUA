import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    BookingsUseCases,
    BookingError,
    type BookingTicket,
    type BookingTicketWithTrip,
    type BookingTransaction,
    type BookingUnitOfWork,
    type BookingsDependencies,
    type IdempotentOperation,
    type IdempotentOperationResult,
} from "./index.js";

const passenger = { id: "passenger-1", role: "PASSENGER" as const };
const trip = {
    id: "trip-1",
    carrierId: "carrier-1",
    origin: "Kyiv",
    destination: "Lviv",
    departureAt: "2040-01-01T10:00:00.000Z",
    arrivalAt: "2040-01-01T16:00:00.000Z",
    price: "500.00",
    capacity: 20,
    occupiedSeats: 2,
    createdAt: "2039-01-01T00:00:00.000Z",
};
const ticket: BookingTicket = {
    id: "ticket-1",
    passengerId: passenger.id,
    tripId: trip.id,
    price: trip.price,
    status: "ACTIVE",
    purchasedAt: "2039-01-01T00:00:00.000Z",
    cancelledAt: null,
};
const ticketWithTrip: BookingTicketWithTrip = { ...ticket, trip };

describe("BookingsUseCases", () => {
    let transaction: BookingTransaction;
    let unitOfWork: BookingUnitOfWork;
    let dependencies: BookingsDependencies;
    let useCases: BookingsUseCases;

    beforeEach(() => {
        transaction = {
            findTripForUpdate: vi.fn(async () => trip),
            findTicketForUpdate: vi.fn(async () => ticket),
            findTicketWithTrip: vi.fn(async () => ticketWithTrip),
            findActiveTicket: vi.fn(async () => undefined),
            createTicket: vi.fn(async () => undefined),
            cancelTicket: vi.fn(async () => undefined),
            adjustOccupiedSeats: vi.fn(async () => undefined),
        };
        unitOfWork = {
            async executeIdempotently<T>(
                operation: IdempotentOperation<T>,
            ): Promise<IdempotentOperationResult<T>> {
                return { ...(await operation.action(transaction)), replayed: false };
            },
        };
        dependencies = {
            repository: {
                findTicket: vi.fn(async () => ticket),
                findTicketWithTrip: vi.fn(async () => ticketWithTrip),
                listTickets: vi.fn(async () => ({
                    items: [ticketWithTrip],
                    page: 1,
                    pageSize: 20,
                    totalItems: 1,
                    totalPages: 1,
                })),
            },
            unitOfWork,
            clock: { now: () => new Date("2039-01-01T00:00:00.000Z") },
            ids: { next: () => "ticket-new" },
        };
        useCases = new BookingsUseCases(dependencies);
    });

    it("runs purchase through injected transaction, clock, and identifier ports", async () => {
        const result = await useCases.purchase(passenger, trip.id, "purchase-key-0001");

        expect(result).toMatchObject({ statusCode: 201, replayed: false });
        expect(transaction.findTripForUpdate).toHaveBeenCalledWith(trip.id);
        expect(transaction.createTicket).toHaveBeenCalledWith(
            expect.objectContaining({
                id: "ticket-new",
                passengerId: passenger.id,
                tripId: trip.id,
                purchasedAt: "2039-01-01T00:00:00.000Z",
            }),
        );
        expect(transaction.adjustOccupiedSeats).toHaveBeenCalledWith(trip.id, 1);
    });

    it("checks cancellation ownership before opening an idempotent transaction", async () => {
        const executeSpy = vi.spyOn(unitOfWork, "executeIdempotently");
        vi.mocked(dependencies.repository.findTicket).mockResolvedValue({
            ...ticket,
            passengerId: "another-passenger",
        });

        await expect(
            useCases.cancel(ticket.id, passenger, "cancel-key-0001"),
        ).rejects.toMatchObject({
            code: "forbidden",
            message: "Ticket belongs to another user",
        } satisfies Partial<BookingError>);
        expect(executeSpy).not.toHaveBeenCalled();
    });
});
