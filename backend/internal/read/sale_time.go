package read

// saleTimeSQL is when a sale happened, for alias o of orders: the tablet's time while it lies in
// [created_at - 7 days, created_at + 5 minutes], else the server's (order_business_date, migration 0059).
const saleTimeSQL = `CASE WHEN o.client_created_at >= o.created_at - interval '7 days'
  AND o.client_created_at <= o.created_at + interval '5 minutes'
  THEN o.client_created_at ELSE o.created_at END`
