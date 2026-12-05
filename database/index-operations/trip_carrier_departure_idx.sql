CREATE INDEX CONCURRENTLY trip_carrier_departure_idx
    ON public.trip (carrier_id, departure_at, id);
