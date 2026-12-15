import type {
    BookingActor,
    BookingPage,
    BookingPageQuery,
    BookingTicket,
    BookingTicketWithTrip,
    BookingsDependencies,
    IdempotentOperationResult,
} from "./contracts.js";
import { BookingError } from "./errors.js";

export class BookingsUseCases {
    constructor(private readonly dependencies: BookingsDependencies) {}

    purchase(
        passenger: BookingActor,
        tripId: string,
        key: string | undefined,
    ): Promise<IdempotentOperationResult<BookingTicketWithTrip>> {
        return this.dependencies.unitOfWork.executeIdempotently({
            userId: passenger.id,
            operation: `ticket.purchase:${tripId}`,
            key,
            request: { tripId },
            action: async (transaction) => {
                const trip = await transaction.findTripForUpdate(tripId);
                if (!trip) {
                    throw new BookingError("not-found", "Trip not found");
                }
                if (Date.parse(trip.departureAt) <= this.dependencies.clock.now().getTime()) {
                    throw new BookingError(
                        "conflict",
                        "Tickets cannot be purchased after departure",
                    );
                }
                if (trip.occupiedSeats >= trip.capacity) {
                    throw new BookingError("conflict", "No seats are available");
                }
                if (await transaction.findActiveTicket(passenger.id, tripId)) {
                    throw new BookingError(
                        "conflict",
                        "An active ticket for this trip already exists",
                    );
                }

                const ticket: BookingTicket = {
                    id: this.dependencies.ids.next(),
                    passengerId: passenger.id,
                    tripId,
                    price: trip.price,
                    status: "ACTIVE",
                    purchasedAt: this.dependencies.clock.now().toISOString(),
                    cancelledAt: null,
                };
                await transaction.createTicket(ticket);
                await transaction.adjustOccupiedSeats(tripId, 1);
                const result = await transaction.findTicketWithTrip(ticket.id);
                if (!result) {
                    throw new Error("Purchased ticket was not found inside its transaction");
                }
                this.dependencies.logger?.log("ticket.purchased", {
                    ticketId: ticket.id,
                    tripId,
                    passengerId: passenger.id,
                });
                return { value: result, statusCode: 201 };
            },
        });
    }

    listMine(
        user: BookingActor,
        query: BookingPageQuery,
    ): Promise<BookingPage<BookingTicketWithTrip>> {
        return this.dependencies.repository.listTickets(user.id, query);
    }

    async findById(id: string, user: BookingActor): Promise<BookingTicketWithTrip> {
        const ticket = await this.dependencies.repository.findTicketWithTrip(id);
        if (!ticket) {
            throw new BookingError("not-found", "Ticket not found");
        }
        if (user.role !== "ADMIN" && ticket.passengerId !== user.id) {
            throw new BookingError("forbidden", "Ticket belongs to another user");
        }
        return ticket;
    }

    async cancel(
        id: string,
        user: BookingActor,
        key: string | undefined,
    ): Promise<IdempotentOperationResult<BookingTicketWithTrip>> {
        const initialTicket = await this.dependencies.repository.findTicket(id);
        if (!initialTicket) {
            throw new BookingError("not-found", "Ticket not found");
        }
        if (initialTicket.passengerId !== user.id) {
            throw new BookingError("forbidden", "Ticket belongs to another user");
        }

        return this.dependencies.unitOfWork.executeIdempotently({
            userId: user.id,
            operation: `ticket.cancel:${id}`,
            key,
            request: { id },
            action: async (transaction) => {
                const trip = await transaction.findTripForUpdate(initialTicket.tripId);
                if (!trip) {
                    throw new BookingError("not-found", "Trip not found");
                }
                const ticket = await transaction.findTicketForUpdate(id);
                if (!ticket) {
                    throw new BookingError("not-found", "Ticket not found");
                }
                if (ticket.passengerId !== user.id) {
                    throw new BookingError("forbidden", "Ticket belongs to another user");
                }
                if (ticket.status !== "ACTIVE") {
                    throw new BookingError("conflict", "Ticket is already cancelled");
                }
                if (Date.parse(trip.departureAt) <= this.dependencies.clock.now().getTime()) {
                    throw new BookingError(
                        "conflict",
                        "Tickets cannot be cancelled after departure",
                    );
                }

                const cancelledAt = this.dependencies.clock.now().toISOString();
                await transaction.cancelTicket(id, cancelledAt);
                await transaction.adjustOccupiedSeats(ticket.tripId, -1);
                const result = await transaction.findTicketWithTrip(id);
                if (!result) {
                    throw new Error("Cancelled ticket was not found inside its transaction");
                }
                this.dependencies.logger?.log("ticket.cancelled", {
                    ticketId: id,
                    tripId: ticket.tripId,
                    passengerId: user.id,
                });
                return { value: result, statusCode: 200 };
            },
        });
    }
}
