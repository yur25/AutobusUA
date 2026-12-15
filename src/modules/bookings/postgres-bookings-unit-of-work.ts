import { BadRequestException, ConflictException } from "@nestjs/common";
import {
    BookingError,
    type IdempotentOperationResult,
    type BookingTransaction,
    type BookingUnitOfWork,
    type IdempotentOperation,
} from "@autobusua/bookings";
import { executeIdempotently, type IdempotencyStore } from "../../common/idempotency.js";
import type { SqlExecutor } from "../../common/database.service.js";
import type { BookingsRepository } from "./bookings.repository.js";

export class PostgresBookingsUnitOfWork implements BookingUnitOfWork {
    constructor(
        private readonly repository: BookingsRepository,
        private readonly idempotencyStore: IdempotencyStore,
    ) {}

    async executeIdempotently<T>(
        operation: IdempotentOperation<T>,
    ): Promise<IdempotentOperationResult<T>> {
        try {
            return await executeIdempotently(
                this.idempotencyStore,
                operation.userId,
                operation.operation,
                operation.key,
                operation.request,
                (executor) => operation.action(this.createTransaction(executor)),
            );
        } catch (error) {
            if (error instanceof BadRequestException) {
                throw new BookingError("bad-request", error.message);
            }
            if (error instanceof ConflictException) {
                throw new BookingError("conflict", error.message);
            }
            throw error;
        }
    }

    private createTransaction(executor: SqlExecutor): BookingTransaction {
        return {
            findTripForUpdate: (id) => this.repository.findTripForUpdate(id, executor),
            findTicketForUpdate: (id) => this.repository.findTicketForUpdate(id, executor),
            findTicketWithTrip: (id) => this.repository.findTicketWithTrip(id, executor),
            findActiveTicket: (passengerId, tripId) =>
                this.repository.findActiveTicket(passengerId, tripId, executor),
            createTicket: (ticket) => this.repository.createTicket(ticket, executor),
            cancelTicket: (id, cancelledAt) =>
                this.repository.cancelTicket(id, cancelledAt, executor),
            adjustOccupiedSeats: (tripId, delta) =>
                this.repository.adjustOccupiedSeats(tripId, delta, executor),
        };
    }
}
