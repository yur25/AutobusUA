CREATE INDEX CONCURRENTLY idempotency_expiry_idx
    ON public.idempotency_record (expires_at);
