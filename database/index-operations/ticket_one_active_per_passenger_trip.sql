CREATE UNIQUE INDEX CONCURRENTLY ticket_one_active_per_passenger_trip
    ON public.ticket (passenger_id, trip_id)
    WHERE status = 'ACTIVE';
