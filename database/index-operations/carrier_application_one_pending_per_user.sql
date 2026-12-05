CREATE UNIQUE INDEX CONCURRENTLY carrier_application_one_pending_per_user
    ON public.carrier_application (applicant_id)
    WHERE status = 'PENDING';
