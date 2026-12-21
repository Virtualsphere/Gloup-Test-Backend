/**
 * What counts as "a chair is taken" for a slot on a date. One definition,
 * shared by the availability screens, the booking guard and the late-payment
 * check, so they can never disagree.
 *
 * A booking occupies the slot when it is confirmed/completed, or booked and
 * paid, or still inside its 5 minute payment hold.
 */
export const PENDING_HOLD_MINUTES = 5;

export const SLOT_OCCUPANCY_SQL = `
  (
    status IN ('confirmed', 'completed')
    OR (status = 'booked' AND payment_status IN ('success', 'sucssess'))
    OR (payment_status = 'pending' AND created_at >= NOW() - INTERVAL ${PENDING_HOLD_MINUTES} MINUTE)
  )
`;

export const SLOT_OCCUPANCY_SQL_ALIASED = SLOT_OCCUPANCY_SQL
  .replace(/\bstatus\b/g, "a.status")
  .replace(/\bpayment_status\b/g, "a.payment_status")
  .replace(/\bcreated_at\b/g, "a.created_at");
