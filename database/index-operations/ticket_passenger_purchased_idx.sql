CREATE INDEX CONCURRENTLY ticket_passenger_purchased_idx
    ON public.ticket (passenger_id, purchased_at DESC, id);
