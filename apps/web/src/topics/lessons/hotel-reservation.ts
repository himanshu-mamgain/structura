import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Two systems in one',
      text: 'A hotel site does two jobs. Search shows many hotels fast, and a slightly old answer is fine. Booking must be exact: the last room may be sold only once. So they use different copies of the data.',
      focus: ['Search Service (place, dates, price)', 'Search Index (cached room counts)', 'Booking Service (hold, pay, confirm)'],
      example: 'about 100 searches for every booking\n405 searches a second, 4 bookings a second',
      remember: 'Search can be wrong. Booking cannot.',
    },
    {
      title: 'Count rooms per night',
      text: 'The database keeps one row for each room type and night, with the rooms in total and the rooms reserved. A stay is a half-open range: the check-in day counts and the check-out day does not. 12 Feb to 14 Feb is 2 nights.',
      focus: ['Booking DB (inventory and reservations)'],
      example: 'Deluxe, 2027-02-12: total 10, reserved 7\nDeluxe, 2027-02-13: total 10, reserved 10 → full',
    },
    {
      title: 'The race for the last room',
      text: 'If every guest reads the count and then writes it back, they all read the same old number. With 10 rooms and 50 guests, a batch of 25 requests all read 0 reserved. All 25 book. That is 15 rooms sold twice.',
      focus: ['Booking Service (hold, pay, confirm)', 'Booking DB (inventory and reservations)'],
      example: '25 reads of "0 reserved" → 25 writes\n25 bookings for 10 rooms',
    },
    {
      title: 'One atomic update',
      text: 'Make the check and the change one statement: add 1 only if reserved is below total. The database locks the row for a moment, so guests go one at a time. The first 10 change a row. The 11th changes 0 rows and hears "sold out".',
      focus: ['Booking DB (inventory and reservations)'],
      example: 'UPDATE room_inventory\nSET reserved = reserved + 1\nWHERE night = \'2027-02-12\' AND reserved < total',
      remember: 'The database decides, not the app.',
    },
    {
      title: 'Hold while they pay',
      text: 'Paying takes a minute. So the same transaction creates a reservation in the state HELD that expires in 10 minutes. The other guests see "sold out" at once. A worker frees holds that were never paid.',
      focus: ['Booking Service (hold, pay, confirm)', 'Hold Expiry Worker (frees unpaid holds)'],
      example: '10 holds, 60% never pay\n6 rooms back on sale after 10 minutes',
    },
    {
      title: 'A retry must not book twice',
      text: 'A guest sees no answer and presses Book again. Every attempt carries an idempotency key, a random code made once. The reservations table has a unique index on it. The retry finds the key and gets the first booking back.',
      focus: ['API Gateway (auth, rate limit)', 'Booking DB (inventory and reservations)'],
      example: 'Idempotency-Key: 7c1f-e0aa-4b21\nINSERT … ON CONFLICT DO NOTHING',
      remember: 'Without a key, a retry takes a second room.',
    },
    {
      title: 'Payment answers late',
      text: 'The card network answers by webhook, a call back to our server. A timeout does not mean failure: the card may have been charged. Keep the reservation pending, and let a daily reconciliation job ask the provider what happened.',
      focus: ['Payment Service (idempotent charges)', 'Payment Provider (external, async)', 'Reconciliation Job (daily compare)'],
      example: 'webhook: payment.succeeded (res_8f2a)\nconfirm only if status = HELD and hold not expired',
    },
    {
      title: 'Overbooking',
      text: 'About 10% of guests do not come. So a hotel may sell more rooms than it has. 10 rooms allow floor(10 × 1.1) = 11 bookings. If 1 guest does not show, 10 arrive for 10 rooms. If too many come, the hotel pays for a room elsewhere.',
      focus: ['Hotel Admin (rooms, rates, overbooking)', 'Booking DB (inventory and reservations)'],
      example: '11 booked − 1 no-show = 10 arrive\n10 rooms: everyone sleeps',
    },
  ],
  quiz: [
    {
      question: '50 guests press Book for the last 10 rooms. The app reads the count and then writes it back. What can happen?',
      options: ['Exactly 10 bookings', 'More than 10 bookings, because many requests read the same old count', 'No bookings', 'The database refuses all of them'],
      answer: 1,
      why: 'The read and the write are two steps. Many requests read "0 reserved" before any of them writes, so all of them book. One conditional UPDATE fixes this.',
    },
    {
      question: 'A guest books 12 Feb to 14 Feb. Which nights use a room?',
      options: ['12, 13 and 14 Feb', '12 and 13 Feb', 'Only 12 Feb', 'Only 14 Feb'],
      answer: 1,
      why: 'A stay is a half-open range. The check-in night counts and the check-out day does not, so the room is free on 14 Feb for the next guest.',
    },
    {
      question: 'The card network does not answer in time. What should the reservation become?',
      options: ['Failed, and free the room at once', 'Confirmed', 'Pending, until the provider is asked what happened', 'Deleted'],
      answer: 2,
      why: 'The card may have been charged. Keep the reservation pending and ask the provider with the same payment id. Then confirm it or refund and free the room.',
    },
  ],
}

export default lesson
