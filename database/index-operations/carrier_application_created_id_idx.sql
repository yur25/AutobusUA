CREATE INDEX CONCURRENTLY carrier_application_created_id_idx
    ON public.carrier_application (created_at DESC, id);
