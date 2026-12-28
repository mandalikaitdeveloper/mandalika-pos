-- 0123: a transfer counted with a difference while stock approval is on. The count waits here;
-- the transfer stays in_transit and no stock moves until another person approves. New table only,
-- so the previous revision ignores it and may still receive such a transfer itself.
SET LOCAL lock_timeout = '5s';

CREATE TABLE transfer_receive_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id        uuid NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  status             text NOT NULL DEFAULT 'pending_approval'
                       CHECK (status IN ('pending_approval','approved','rejected')),
  items              jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  discrepancy_reason text NOT NULL,
  received_via       text NOT NULL CHECK (received_via IN ('pos','backoffice')),
  idempotency_key    text,                     -- the tablet's receipt key; NULL from the Backoffice
  requested_by       uuid NOT NULL,            -- who counted; bare, like transfer_receive_approvals
  requested_at       timestamptz NOT NULL DEFAULT now(),
  received_by        uuid,                     -- the PIN approver of a tablet receipt
  decided_by         uuid,
  decided_at         timestamptz,
  decision_note      text,
  CHECK (status <> 'rejected' OR length(btrim(coalesce(decision_note,''))) > 0)
);
CREATE UNIQUE INDEX transfer_receive_requests_one_pending
  ON transfer_receive_requests (transfer_id) WHERE status = 'pending_approval';
CREATE INDEX transfer_receive_requests_transfer ON transfer_receive_requests (transfer_id);
