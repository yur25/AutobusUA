import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Inject,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { BookingError, BookingsUseCases } from "@autobusua/bookings";
import { IDEMPOTENCY_STORE, type IdempotencyStore } from "../../common/idempotency.js";
import { StructuredLogger } from "../../common/structured-logger.js";
import type { User } from "../../common/domain.js";
import { BOOKINGS_REPOSITORY, type BookingsRepository } from "./bookings.repository.js";
import type { TicketQueryDto } from "./bookings.dto.js";
import { PostgresBookingsUnitOfWork } from "./postgres-bookings-unit-of-work.js";

@Injectable()
export class BookingsService {
    private readonly useCases: BookingsUseCases;

    constructor(
        @Inject(BOOKINGS_REPOSITORY) private readonly repository: BookingsRepository,
        @Inject(IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStore,
        private readonly logger: StructuredLogger,
    ) {
        this.useCases = new BookingsUseCases({
            repository,
            unitOfWork: new PostgresBookingsUnitOfWork(repository, idempotencyStore),
            clock: { now: () => new Date() },
            ids: { next: randomUUID },
            logger: { log: (event, details) => logger.log(event, details) },
        });
    }

    purchase(passenger: User, tripId: string, key: string | undefined) {
        return this.mapDomainError(this.useCases.purchase(passenger, tripId, key));
    }

    listMine(user: User, query: TicketQueryDto) {
        return this.mapDomainError(this.useCases.listMine(user, query));
    }

    findById(id: string, user: User) {
        return this.mapDomainError(this.useCases.findById(id, user));
    }

    cancel(id: string, user: User, key: string | undefined) {
        return this.mapDomainError(this.useCases.cancel(id, user, key));
    }

    private mapDomainError<T>(result: Promise<T>): Promise<T> {
        return result.catch((error: unknown) => {
            if (!(error instanceof BookingError)) {
                throw error;
            }
            switch (error.code) {
                case "bad-request":
                    throw new BadRequestException(error.message);
                case "not-found":
                    throw new NotFoundException(error.message);
                case "forbidden":
                    throw new ForbiddenException(error.message);
                case "conflict":
                    throw new ConflictException(error.message);
            }
        });
    }
}
