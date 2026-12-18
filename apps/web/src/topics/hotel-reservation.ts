import type { Trace } from '@structura/shared'
import { shortNumber } from '../learn/numbers'
import { defaultTrace, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch. The simulator replays one last-rooms rush: many guests press Book for
// the same room type and the same two nights. The race is worked out request by request, not
// guessed. Stated assumptions: the app server handles 25 requests at once, a booking holds its
// row lock for 5 ms, every 10th guest's request times out and is retried, a hold lasts 10
// minutes, and 10% of confirmed guests never turn up.

const APP_CONCURRENCY = 25
const LOCK_MS = 5
const RETRY_EVERY = 10
const HOLD_MINUTES = 10
const NO_SHOW_PCT = 10
const RATE = 8500 // rupees a night
const NIGHTS = 2 // Fri 12 Feb and Sat 13 Feb 2027; checkout on Sun 14 Feb is not a night

const ROOMS = ['1 room left', '10 rooms left', '40 rooms left']
const ROOM_COUNT = [1, 10, 40]
const GUESTS = ['2 guests', '50 guests', '500 guests']
const GUEST_COUNT = [2, 50, 500]
const METHODS = ['Check the count, then write (no lock)', 'One atomic conditional update']
const FLOWS = ['Pay first, then book', `Hold ${HOLD_MINUTES} minutes, then pay`]
const ABANDON = ['Everyone who gets a room pays', '60% never pay']
const RETRIES = ['Retries have no idempotency key', 'Retries carry an idempotency key']
const OVERBOOK = ['No overbooking', 'Allow 10% overbooking']

const L = {
  guest: 'Guest (web or app)',
  gateway: 'API Gateway (auth, rate limit)',
  search: 'Search Service (place, dates, price)',
  index: 'Search Index (cached room counts)',
  booking: 'Booking Service (hold, pay, confirm)',
  db: 'Booking DB (inventory and reservations)',
  expiry: 'Hold Expiry Worker (frees unpaid holds)',
  payment: 'Payment Service (idempotent charges)',
  provider: 'Payment Provider (external, async)',
  events: 'Booking Events (queue)',
  notify: 'Notification Worker (email, SMS)',
  admin: 'Hotel Admin (rooms, rates, overbooking)',
  recon: 'Reconciliation Job (daily compare)',
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const inr = (n: number) => `₹${n >= 1000 ? shortNumber(n) : n}`

interface Race {
  reserved: number // rows now holding a room
  guestsWithRoom: number
  duplicateRows: number // a retry that took a second room
  rejectedGuests: number
  replays: number // retries answered with the first booking
  retries: number
  lastWaitMs: number
}

// Every request, in order: guest 1, guest 2 … and, after every 10th guest, that guest's retry.
// Without a lock, each batch of 25 requests reads the count at the same moment, so all of them
// see the same number and all of them write. With one atomic update, requests go one at a time.
function race(total: number, guests: number, atomic: boolean, key: boolean): Race {
  const reqs: { guest: number; retry: boolean }[] = []
  for (let g = 1; g <= guests; g++) {
    reqs.push({ guest: g, retry: false })
    if (g % RETRY_EVERY === 0) reqs.push({ guest: g, retry: true })
  }
  const batch = atomic ? 1 : Math.min(reqs.length, APP_CONCURRENCY)
  const got = new Set<number>()
  let reserved = 0
  let duplicateRows = 0
  let replays = 0
  let processed = 0
  for (let s = 0; s < reqs.length; s += batch) {
    const chunk = reqs.slice(s, s + batch)
    const seen = reserved
    for (const r of chunk) {
      if (r.retry && key) {
        replays++ // the unique key makes the database return the first booking
        continue
      }
      processed++
      if (atomic ? reserved < total : seen < total) {
        reserved++
        if (r.retry && got.has(r.guest)) duplicateRows++
        else if (!r.retry) got.add(r.guest)
      }
    }
  }
  return {
    reserved,
    guestsWithRoom: got.size,
    duplicateRows,
    rejectedGuests: guests - got.size,
    replays,
    retries: reqs.filter((r) => r.retry).length,
    lastWaitMs: processed * LOCK_MS,
  }
}

const simulator: Simulator = {
  fields: [
    { id: 'rooms', label: 'Rooms left of this type (both nights)', options: ROOMS },
    { id: 'guests', label: 'Guests who press Book in the same second', options: GUESTS },
    { id: 'method', label: 'How the room count is changed', options: METHODS },
    { id: 'flow', label: 'Order of steps', options: FLOWS },
    { id: 'abandon', label: 'What guests do at the payment page', options: ABANDON },
    { id: 'retries', label: 'Timed-out requests (1 in 10 guests retries)', options: RETRIES },
    { id: 'overbook', label: 'Overbooking', options: OVERBOOK },
  ],
  defaults: {
    rooms: ROOMS[1],
    guests: GUESTS[1],
    method: METHODS[1],
    flow: FLOWS[1],
    abandon: ABANDON[1],
    retries: RETRIES[1],
    overbook: OVERBOOK[0],
  },
  run(values) {
    const ri = ROOMS.includes(values.rooms) ? ROOMS.indexOf(values.rooms) : 1
    const gi = GUESTS.includes(values.guests) ? GUESTS.indexOf(values.guests) : 1
    const rooms = ROOM_COUNT[ri]
    const arrivals = GUEST_COUNT[gi]
    const atomic = values.method !== METHODS[0]
    const hold = values.flow !== FLOWS[0]
    const leave = values.abandon === ABANDON[1]
    const key = values.retries === RETRIES[1]
    const over = values.overbook === OVERBOOK[1]

    const total = over ? Math.floor(rooms * 1.1) : rooms
    // Pay first: guests who never pay also never press Book, so they never reach the count.
    const quitEarly = !hold && leave ? Math.round(arrivals * 0.6) : 0
    const guests = arrivals - quitEarly
    const r = race(total, guests, atomic, key)
    const price = RATE * NIGHTS
    const steps: Trace['steps'] = []

    steps.push({
      text: `A guest searches for Mumbai, Fri 12 to Sun 14 Feb 2027, 2 guests. The Search Service answers from the Search Index, a cached copy of room counts and prices that is refreshed every 30 seconds (an assumption), so a hotel with a few rooms left can show "${rooms} left" a few seconds after the last one went. That is fine: search only helps the guest choose and is never trusted for the sale. Search is about 100 times more frequent than booking (an assumption), so it runs on its own copy of the data, away from the bookings.`,
      nodes: [L.guest, L.gateway, L.search, L.index],
      data: `GET /search?place=Mumbai&checkin=2027-02-12&checkout=2027-02-14&guests=2\n→ Sea View Hotel, Deluxe: ${inr(RATE)} a night, ${rooms} left (cached 12 s ago)`,
    })

    steps.push({
      text: `The guest picks the Deluxe room. A stay is a half-open range of dates: the check-in day is in, the check-out day is out. 12 Feb to 14 Feb is ${plural(NIGHTS, 'night')}, 12 and 13 Feb, and 14 Feb is free for the next guest. The inventory is kept per night: one row for each hotel, room type and night, with the number of rooms in total and the number reserved. So this booking must change two rows. The price is ${NIGHTS} × ${inr(RATE)} = ${inr(price)}.`,
      nodes: [L.guest, L.gateway, L.booking, L.db],
      data: `stay [2027-02-12, 2027-02-14) = ${NIGHTS} nights\nrows: (hotel 4021, deluxe, 2027-02-12) and (hotel 4021, deluxe, 2027-02-13)\ntotal = ${total}${over ? ` (${plural(rooms, 'room')} × 1.1, rounded down)` : ''} · price ${NIGHTS} × ${RATE} = ${price}`,
    })

    const first = atomic
      ? `Every guest runs UPDATE room_inventory SET reserved = reserved + 1 WHERE … AND reserved < total, once per night, in a single transaction. The check and the change are one statement, and the database lets only one transaction change a row at a time. So it accepts exactly ${total}: ${plural(r.guestsWithRoom, 'guest')} get${r.guestsWithRoom === 1 ? 's' : ''} a room and ${r.rejectedGuests} are told "sold out". The price is waiting: a booking holds the row for about ${LOCK_MS} ms, so a row can do ${1000 / LOCK_MS} bookings a second, and the last of the ${shortNumber(guests + r.retries)} requests waits ${(r.lastWaitMs / 1000).toFixed(1)} s.`
      : `Every guest first reads the count (SELECT reserved), sees that it is below ${total}, and then writes reserved + 1. Between the read and the write, other requests read the same old number. The app server runs ${APP_CONCURRENCY} requests at once (an assumption), so a whole batch of ${Math.min(guests + r.retries, APP_CONCURRENCY)} sees "${0} reserved" and every one of them books. ${r.reserved > total ? `${r.reserved} rows were written for ${plural(total, 'room')}: ${r.reserved - total} too many.` : `This time ${r.reserved} rows for ${plural(total, 'room')}: it fits, but only by luck of the timing.`}`
    steps.push({
      text: first,
      nodes: [L.booking, L.db],
      data: atomic
        ? `UPDATE room_inventory SET reserved = reserved + 1\n WHERE hotel_id = 4021 AND room_type = 'deluxe' AND night = '2027-02-12'\n   AND reserved < total;   -- 1 row changed = got it, 0 = sold out\naccepted: ${r.reserved}/${total} · sold out: ${r.rejectedGuests} guests · last wait ${(r.lastWaitMs / 1000).toFixed(1)} s`
        : `SELECT reserved FROM room_inventory WHERE … → 0   (25 requests all read 0)\nUPDATE room_inventory SET reserved = reserved + 1 WHERE …   (25 writes)\nrows written: ${r.reserved} for ${plural(total, 'room')} → ${r.reserved > total ? `OVERSOLD by ${r.reserved - total}` : 'fits'}`,
    })

    const held = r.reserved
    const abandoned = hold && leave ? Math.round(held * 0.6) : 0
    const paying = hold ? held - abandoned : held
    if (hold) {
      steps.push({
        text: `With a hold, the booking is not final yet. The same transaction also inserts a reservation in the state HELD with an expiry ${HOLD_MINUTES} minutes from now, so the rooms are taken while the guest pays. ${held} holds were made. ${rooms === 1 && guests > 1 ? 'The 1 room is now off sale for everyone else.' : `The other ${r.rejectedGuests} guests see "sold out" at once and do not waste time on a card form.`} The cost: a guest who opens the payment page and walks away keeps the room locked for ${HOLD_MINUTES} minutes.`,
        nodes: [L.booking, L.db],
        data: `INSERT INTO reservations (status, hold_expires_at, ...)\nVALUES ('HELD', now() + interval '${HOLD_MINUTES} minutes', ...)\nholds: ${held} · refused straight away: ${r.rejectedGuests}`,
      })
    } else {
      steps.push({
        text: `With pay first, the guest pays and only then the booking is tried, so nothing protects the room while the guest types a card number. ${quitEarly > 0 ? `${quitEarly} of the ${arrivals} guests leave at the card form and never reach the count, so ${guests} try to book. ` : ''}${guests} guests pay ${inr(price)} each. ${r.rejectedGuests} of them then learn the room is gone and need a refund of ${inr(price)}: ${inr(price * r.rejectedGuests)} to send back, with provider fees on each charge that are usually not returned, and ${r.rejectedGuests} unhappy guests.`,
        nodes: [L.guest, L.payment, L.provider, L.booking],
        data: `charged: ${guests} × ${price} = ${guests * price}\nroom found: ${r.guestsWithRoom} · refunds: ${r.rejectedGuests} × ${price} = ${r.rejectedGuests * price}`,
      })
    }

    steps.push({
      text: key
        ? `${r.retries} of the ${guests} guests do not get an answer in time and press Book again (1 in ${RETRY_EVERY}, an assumption). Each request carries an idempotency key, one code per click of the button, kept in a column with a unique index. The retry hits the unique index, so the database returns the first booking instead of making a second. ${r.replays} retries replayed, 0 extra rooms taken, 0 double charges.`
        : `${r.retries} of the ${guests} guests do not get an answer in time and press Book again (1 in ${RETRY_EVERY}, an assumption). Nothing says the second request is the same click, so it is a new booking. ${r.duplicateRows} retries found a free room and took a second one for the same guest, who is also charged twice. The other ${r.retries - r.duplicateRows} were refused only because the rooms had run out.`,
      nodes: [L.guest, L.gateway, L.booking, L.db],
      data: key
        ? `Idempotency-Key: 7c1f-e0aa-4b21\nINSERT … ON CONFLICT (idempotency_key) DO NOTHING → 0 rows → return the saved reservation\nretries: ${r.retries} · replays: ${r.replays} · duplicate rooms: 0`
        : `retries: ${r.retries} · duplicate rooms taken: ${r.duplicateRows}\nthe same guest now holds ${r.duplicateRows} extra room${r.duplicateRows === 1 ? '' : 's'} and was charged ${r.duplicateRows} extra time${r.duplicateRows === 1 ? '' : 's'}`,
    })

    const unknown = Math.floor(paying / 10)
    steps.push({
      text: `${hold ? `${paying} of the ${held} holders pay${abandoned ? `; ${abandoned} never do` : ''}.` : `The ${held} reservations are made (${r.guestsWithRoom} guests${r.duplicateRows ? `, ${r.duplicateRows} of them with a second room from a retry` : ''}).`} The Booking Service never calls the card network itself: it asks the Payment Service, which sends one charge with the reservation's own id as the idempotency key, so a repeated call can never charge twice. The Payment Provider answers later, with a webhook (a call back to our server). If the answer is lost, the reservation stays PAYMENT_PENDING: about 1 in 10 timeouts (${unknown} here) leave the outcome unknown, and the guest is neither told "confirmed" nor "failed".`,
      nodes: [L.booking, L.payment, L.provider],
      data: `POST /charges  Idempotency-Key: res_8f2a  amount: ${price}\nprovider → webhook: payment.succeeded (res_8f2a)\npaid: ${paying - unknown} · outcome unknown: ${unknown} (asked again by the Reconciliation Job)`,
    })

    steps.push({
      text: `${hold ? 'On the webhook the Booking Service moves the reservation from HELD to CONFIRMED in one update that also checks the hold has not expired' : 'The webhooks are in, so the Booking Service stores each reservation as CONFIRMED'}, and writes a "booking confirmed" event in the same transaction. The Booking Events queue then wakes the Notification Worker, which sends the email and SMS, and tells the Search Index the new counts. If the email is slow, the booking is still safe.`,
      nodes: [L.booking, L.db, L.events, L.notify, L.index],
      data: `${hold ? "UPDATE reservations SET status = 'CONFIRMED'\n WHERE id = 'res_8f2a' AND status = 'HELD' AND hold_expires_at > now();" : "INSERT INTO reservations (…, status) VALUES (…, 'CONFIRMED');"}\nevent: booking.confirmed {hotel: 4021, nights: 2, price: ${price}}\nconfirmed now: ${paying}`,
    })

    if (hold && abandoned > 0) {
      const back = Math.min(r.rejectedGuests, abandoned)
      steps.push({
        text: `${abandoned} holders (60% of ${held}) never paid. After ${HOLD_MINUTES} minutes the Hold Expiry Worker finds reservations that are still HELD with an old expiry, marks them EXPIRED and subtracts one from reserved on both nights. So ${abandoned} ${abandoned === 1 ? 'room goes' : 'rooms go'} back on sale. ${back > 0 ? `${back} of the ${r.rejectedGuests} guests who saw "sold out" refresh and get ${back === 1 ? 'one' : 'them'}.` : 'Nobody else was waiting.'} A payment that arrives after the expiry must be refunded: the guard on the update above refuses it.`,
        nodes: [L.expiry, L.db, L.index],
        data: `UPDATE reservations SET status = 'EXPIRED'\n WHERE status = 'HELD' AND hold_expires_at < now();   → ${abandoned} rows\nreserved: ${held} → ${held - abandoned}   rooms back on sale: ${abandoned}`,
      })
    }

    const noShows = Math.floor((paying * NO_SHOW_PCT) / 100)
    const arrive = paying - noShows
    const walked = Math.max(0, arrive - rooms)
    steps.push({
      text: over
        ? `${total === rooms ? `With ${plural(rooms, 'room')}, 10% extra rounds down to nothing, so the hotel can sell only ${total}.` : `The hotel allows ${total} bookings for ${rooms} rooms (${rooms} × 1.1, rounded down) because about ${NO_SHOW_PCT}% of confirmed guests do not come.`} On the day, ${paying} confirmed − ${noShows} no-shows = ${arrive} arrive for ${plural(rooms, 'room')}. ${walked > 0 ? `${walked} guest${walked === 1 ? '' : 's'} must be moved to another hotel at the hotel's cost: this is the price of overbooking.` : 'Everyone gets a room. When the guess is wrong, the hotel pays for a room elsewhere.'} The Hotel Admin screen sets the limit.`
        : `The daily Reconciliation Job compares the Booking DB with the Payment Provider's list of charges. It finds every PAYMENT_PENDING reservation (${unknown} here), asks the provider what happened, and either confirms the booking or refunds and frees the room. It also counts: reserved on each night must equal the number of live reservations that cover it. ${plural(rooms, 'room')} with no overbooking means ${paying} confirmed ≤ ${rooms}: no guest is ever walked.`,
      nodes: over ? [L.admin, L.db, L.recon] : [L.recon, L.provider, L.db],
      data: over
        ? `total = floor(${rooms} × 1.1) = ${total}\nconfirmed ${paying} − no-shows ${noShows} = arrivals ${arrive} vs ${plural(rooms, 'room')}\nwalked to another hotel: ${walked}`
        : `pending reservations asked about: ${unknown}\nreserved(night) vs count(live reservations): must match\nconfirmed ${paying} ≤ rooms ${rooms}`,
    })

    return {
      input: `${rooms} room${rooms === 1 ? '' : 's'} · ${arrivals} guests · ${atomic ? 'atomic update' : 'no lock'} · ${hold ? 'hold' : 'pay first'}${leave ? ' · 60% never pay' : ''}${key ? ' · idempotency key' : ' · no key'}${over ? ' · overbook 10%' : ''}`,
      steps,
    }
  },
}

export const hotelReservation: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'hotel-reservation',
  title: 'Hotel Reservation System (Booking.com-style)',
  blurb: 'Search many hotels fast, then sell the last room once: inventory per night, atomic updates, timed holds, idempotent payments and overbooking',
  guides: ['proximity-service', 'key-concepts-to-understand-database-sharding', 'concurrency-is-not-parallelism'],
  takeaways: [
    'Keep room counts per hotel, room type and night: a stay is a half-open date range, so a 2-night stay changes two rows and the check-out day stays free.',
    'Never read the count and write it back in two steps: use one conditional update (reserved < total) so the database decides who gets the last room.',
    'Search and booking are different workloads: search reads a fast, slightly stale copy; only the booking path reads the real count.',
    'Hold the room for a few minutes while the guest pays, and have a worker free expired holds, so card forms never sell a room twice.',
    'Give every booking click an idempotency key with a unique index, so a retry returns the first booking instead of taking a second room and charging again.',
    'Treat payment as asynchronous: a timeout means unknown, so keep the reservation pending and let a reconciliation job ask the provider.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'search', label: 'Search path' },
      { id: 'book', label: 'Booking path' },
      { id: 'pay', label: 'Payment' },
    ],
    nodes: [
      { id: 'guest', label: L.guest, shape: 'ellipse', color: 'blue', group: null },
      { id: 'gateway', label: L.gateway, shape: 'rectangle', color: 'violet', group: null },
      { id: 'search', label: L.search, shape: 'rectangle', color: 'violet', group: 'search' },
      { id: 'index', label: L.index, shape: 'rectangle', color: 'red', group: 'search' },
      { id: 'booking', label: L.booking, shape: 'rectangle', color: 'violet', group: 'book' },
      { id: 'db', label: L.db, shape: 'rectangle', color: 'green', group: 'book' },
      { id: 'expiry', label: L.expiry, shape: 'rectangle', color: 'orange', group: 'book' },
      { id: 'payment', label: L.payment, shape: 'rectangle', color: 'violet', group: 'pay' },
      { id: 'provider', label: L.provider, shape: 'hexagon', color: 'grey', group: 'pay' },
      { id: 'events', label: L.events, shape: 'rectangle', color: 'yellow', group: null },
      { id: 'notify', label: L.notify, shape: 'rectangle', color: 'orange', group: null },
      { id: 'admin', label: L.admin, shape: 'ellipse', color: 'blue', group: null },
      { id: 'recon', label: L.recon, shape: 'rectangle', color: 'orange', group: 'pay' },
    ],
    edges: [
      { from: 'guest', to: 'gateway', label: 'search, book, pay', dashed: false },
      { from: 'gateway', to: 'search', label: 'search', dashed: false },
      { from: 'search', to: 'index', label: 'read cached counts', dashed: false },
      { from: 'gateway', to: 'booking', label: 'book', dashed: false },
      { from: 'booking', to: 'db', label: 'atomic update + hold', dashed: false },
      { from: 'booking', to: 'payment', label: 'charge (reservation id)', dashed: false },
      { from: 'payment', to: 'provider', label: 'charge', dashed: false },
      { from: 'provider', to: 'payment', label: 'webhook: paid', dashed: true },
      { from: 'payment', to: 'booking', label: 'paid or failed', dashed: false },
      { from: 'booking', to: 'events', label: 'booking confirmed', dashed: false },
      { from: 'events', to: 'notify', label: 'email, SMS', dashed: false },
      { from: 'events', to: 'index', label: 'refresh counts', dashed: true },
      { from: 'expiry', to: 'db', label: 'free expired holds', dashed: false },
      { from: 'admin', to: 'db', label: 'rooms, rates', dashed: false },
      { from: 'recon', to: 'provider', label: 'list charges', dashed: false },
      { from: 'recon', to: 'db', label: 'compare and fix', dashed: false },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'hotels',
        name: 'hotels',
        columns: [
          { name: 'hotel_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'city', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'lat_lng', type: 'point', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(city): list hotels in a city', 'GiST (lat_lng): hotels near a point'],
      },
      {
        id: 'room_types',
        name: 'room_types',
        columns: [
          { name: 'room_type_id', type: 'bigint', pk: true, fk: null, nullable: false, unique: false },
          { name: 'hotel_id', type: 'bigint', pk: false, fk: 'hotels.hotel_id', nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'rooms_total', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'base_rate', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(hotel_id): the room types of a hotel'],
      },
      {
        id: 'room_inventory',
        name: 'room_inventory',
        columns: [
          { name: 'room_type_id', type: 'bigint', pk: true, fk: 'room_types.room_type_id', nullable: false, unique: false },
          { name: 'night', type: 'date', pk: true, fk: null, nullable: false, unique: false },
          { name: 'total', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'reserved', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'rate', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(room_type_id, night): the primary key, one row per night', 'CHECK (reserved <= total): the last line of defence'],
      },
      {
        id: 'reservations',
        name: 'reservations',
        columns: [
          { name: 'reservation_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'idempotency_key', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'guest_id', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
          { name: 'room_type_id', type: 'bigint', pk: false, fk: 'room_types.room_type_id', nullable: false, unique: false },
          { name: 'check_in', type: 'date', pk: false, fk: null, nullable: false, unique: false },
          { name: 'check_out', type: 'date', pk: false, fk: null, nullable: false, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'hold_expires_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
          { name: 'total_price', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(idempotency_key): unique, so a retry cannot make a second booking', '(status, hold_expires_at): find expired holds', '(guest_id): my trips'],
      },
      {
        id: 'payments',
        name: 'payments',
        columns: [
          { name: 'payment_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'reservation_id', type: 'text', pk: false, fk: 'reservations.reservation_id', nullable: false, unique: false },
          { name: 'provider_ref', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'status', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'amount', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(reservation_id): the charges of a booking', '(status): find PENDING charges to reconcile'],
      },
    ],
    relations: [
      { from: 'room_types', to: 'hotels', kind: 'one-to-many', label: 'belongs to' },
      { from: 'room_inventory', to: 'room_types', kind: 'one-to-many', label: 'counts nights of' },
      { from: 'reservations', to: 'room_types', kind: 'one-to-many', label: 'books' },
      { from: 'payments', to: 'reservations', kind: 'one-to-many', label: 'pays for' },
    ],
  },
  explanation: {
    title: 'Hotel Reservation System (Booking.com-style)',
    summary:
      'A hotel reservation system lets guests search thousands of hotels for given dates and book a room. The search side is read-heavy and can use a cached copy. The booking side must never sell a room twice, so it keeps a count of rooms left for every room type and night, changes it with one atomic conditional update, holds the room while the guest pays, and makes retries and payments safe.',
    sections: [
      {
        heading: 'Overview',
        body: 'Two different systems live in one product. Search answers "which hotels in Mumbai have a deluxe room for 12 to 14 Feb under ₹10k?" for many guests at once, and a slightly old answer is fine. Booking answers "can I have this room?" and must be exactly right: two guests must not get the same last room.\n\nThe hard parts are the last room (a race between guests), the days (a stay covers several nights, and each night has its own count), the money (the card network answers late, or not at all) and the clicks (a timed-out guest presses Book again).\n\nIn the simulator, 50 guests press Book at once for 10 rooms. Without a lock, a batch of 25 requests all read "0 reserved", and 25 bookings are written for 10 rooms. With one atomic update, exactly 10 succeed and 40 are told "sold out".',
      },
      {
        heading: 'Requirements',
        body: 'What it must do:\n- Hotel managers add hotels, room types, room counts and nightly rates.\n- Guests search by place, dates, guests and price, and open a hotel.\n- Guests book, pay, cancel and see their trips.\n- Send a confirmation by email and SMS.\n\nHow well it must do it:\n- A room is never sold twice (unless the hotel chooses to overbook).\n- A retried click never books or charges twice.\n- Search answers in under 300 ms; booking is allowed to take a second.\n- A payment that times out is never lost or charged without a booking.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Hotels: 10,000, each with 100 rooms in 5 room types = 1 million rooms.\n- Bookings: 70% full × 1 million rooms = 700k room-nights a day. A stay is 2 nights on average, so 350k bookings a day = 4 a second, about 40 a second at a 10× peak.\n- Searches: 100 per booking = 35 million a day = 405 a second, about 4k a second at peak.\n- Inventory rows: 10,000 hotels × 5 room types × 365 days = 18.25 million rows. At about 50 bytes each that is 912 MB: it fits in one database.\n- Reservations: 350k a day × 365 = about 128 million a year, 38 GB at 300 bytes each.\n- Hot row: one room type on one night can do about 200 updates a second (5 ms each), far more than the 40 a second the whole system sees.',
      },
      {
        heading: 'Step by step',
        body: '1. The Guest (web or app) sends a search through the API Gateway (auth, rate limit) to the Search Service (place, dates, price), which reads the Search Index (cached room counts).\n2. The guest picks a room. The Booking Service (hold, pay, confirm) runs one transaction in the Booking DB (inventory and reservations): a conditional update of reserved on every night, and a new reservation in the state HELD with an expiry.\n3. If the update changes no row, the room is gone and the guest sees "sold out".\n4. The Booking Service (hold, pay, confirm) asks the Payment Service (idempotent charges), which sends one charge to the Payment Provider (external, async) using the reservation id as the idempotency key.\n5. The provider calls back with a webhook. The Booking Service confirms the reservation and writes a Booking Events (queue) message.\n6. The Notification Worker (email, SMS) sends the confirmation, and the Search Index (cached room counts) is refreshed.\n7. The Hold Expiry Worker (frees unpaid holds) finds old HELD reservations and frees their nights.\n8. The Reconciliation Job (daily compare) lists the provider\'s charges, compares them with the Booking DB (inventory and reservations) and repairs the differences. The Hotel Admin (rooms, rates, overbooking) screen changes room counts and rates.',
      },
      {
        heading: 'Components',
        body: '- Guest (web or app): searches, books and pays.\n- API Gateway (auth, rate limit): signs the guest in and limits request rates.\n- Search Service (place, dates, price): finds hotels for a place, dates and price.\n- Search Index (cached room counts): a fast, slightly old copy of hotels, rates and rooms left.\n- Booking Service (hold, pay, confirm): changes the room count, creates holds and confirms bookings.\n- Booking DB (inventory and reservations): the one source of truth for rooms left and bookings, in a SQL database.\n- Hold Expiry Worker (frees unpaid holds): turns expired holds into EXPIRED and gives the rooms back.\n- Payment Service (idempotent charges): sends each charge once, with an idempotency key.\n- Payment Provider (external, async): the card network, which answers later by webhook.\n- Booking Events (queue): carries "booking confirmed" and "booking cancelled" messages.\n- Notification Worker (email, SMS): sends confirmations.\n- Hotel Admin (rooms, rates, overbooking): where hotel managers set rooms, rates and the overbooking limit.\n- Reconciliation Job (daily compare): finds payments and bookings that disagree and fixes them.',
      },
      {
        heading: 'Key decisions',
        body: '- Count per night, not per booking. One row for each room type and night makes "is there a room for every night?" a few row updates, and a half-open range makes back-to-back stays work.\n- SQL, not a cache, for the sale. The count and the reservation change in one transaction with a CHECK (reserved <= total) as a safety net. A cache like Redis is for search.\n- One atomic conditional update, not read-then-write. See the simulator.\n- Hold, then pay. Pay-first saves the hold logic but charges guests who lose the race, and every loser needs a refund.\n- Idempotency key per click, stored with a unique index.\n- Overbook or not. Hotels expect about 10% of guests not to come, so many allow total above the real rooms. It trades empty rooms against walking guests to another hotel.\n- Update rows in date order so two bookings never wait on each other in a circle (a deadlock).',
      },
      {
        heading: 'Scaling and failure',
        body: '- Search: more replicas of the Search Index; shard by city or by a map grid (see the Proximity Service topic). Stale counts are fine.\n- Booking: one database holds all inventory (912 MB); scale reads with replicas, and shard by hotel id if needed. A booking touches one hotel only, so it stays inside one shard.\n- Hot rows: a festival weekend in one city means thousands of guests on the same few rows. Queue them per hotel, or add a waiting room as in the Ticket Booking topic.\n- Payment provider down: keep the reservation PAYMENT_PENDING or HELD, let the guest retry, and let the expiry free it.\n- Lost webhook: the Reconciliation Job asks the provider about every pending payment.\n- Database failover: a replica must not take writes until it is the primary, or two primaries could each sell the last room.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- Two guests book the last room at the same moment. What happens?\n- Why not just lock the room in Redis?\n- How do you keep search fast without selling rooms that are gone?\n- What if the payment times out?\n- A guest presses Book twice. Why is there one booking?\n- How would you support overbooking, or cancellations and refunds?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Book every night in one transaction',
        language: 'javascript',
        source: `// One conditional UPDATE per night, oldest night first (so two bookings never wait on each other in a circle).
// If any night has no room, roll back the whole booking.
async function book(db, { roomTypeId, checkIn, nights, key, guestId }) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const days = Array.from({ length: nights }, (_, i) => addDays(checkIn, i)) // [checkIn, checkOut)
    for (const night of days) {
      const res = await client.query(
        'UPDATE room_inventory SET reserved = reserved + 1 WHERE room_type_id = $1 AND night = $2 AND reserved < total',
        [roomTypeId, night]
      )
      if (res.rowCount === 0) throw new Error('SOLD_OUT') // that night is full
    }
    const hold = await client.query(
      "INSERT INTO reservations (reservation_id, idempotency_key, guest_id, room_type_id, check_in, check_out, status, hold_expires_at) " +
      "VALUES ($1, $2, $3, $4, $5, $6, 'HELD', now() + interval '10 minutes') ON CONFLICT (idempotency_key) DO NOTHING RETURNING reservation_id",
      [newId(), key, guestId, roomTypeId, checkIn, addDays(checkIn, nights)]
    )
    if (hold.rowCount === 0) throw new Error('DUPLICATE') // a retry: roll back this attempt's counts
    await client.query('COMMIT')
    return hold.rows[0].reservation_id
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}`,
        versions: [
          {
            language: 'python',
            source: `def book(conn, room_type_id, check_in, nights, key, guest_id):
    with conn:  # one transaction: commit on success, roll back on any error
        cur = conn.cursor()
        for i in range(nights):  # oldest night first
            night = check_in + timedelta(days=i)
            cur.execute(
                "UPDATE room_inventory SET reserved = reserved + 1 "
                "WHERE room_type_id = %s AND night = %s AND reserved < total",
                (room_type_id, night),
            )
            if cur.rowcount == 0:
                raise SoldOut(night)  # leaving the block rolls everything back
        cur.execute(
            "INSERT INTO reservations (reservation_id, idempotency_key, guest_id, room_type_id, check_in, check_out, status, hold_expires_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, 'HELD', now() + interval '10 minutes') "
            "ON CONFLICT (idempotency_key) DO NOTHING RETURNING reservation_id",
            (new_id(), key, guest_id, room_type_id, check_in, check_in + timedelta(days=nights)),
        )
        row = cur.fetchone()
        if row is None:
            raise Duplicate()  # a retry: undo this attempt's counts
        return row[0]`,
          },
          {
            language: 'java',
            source: `String book(Connection c, long roomTypeId, LocalDate checkIn, int nights, String key, long guestId) throws SQLException {
  c.setAutoCommit(false); // one transaction for all nights
  try {
    for (int i = 0; i < nights; i++) { // oldest night first
      try (PreparedStatement ps = c.prepareStatement(
          "UPDATE room_inventory SET reserved = reserved + 1 WHERE room_type_id = ? AND night = ? AND reserved < total")) {
        ps.setLong(1, roomTypeId);
        ps.setDate(2, Date.valueOf(checkIn.plusDays(i)));
        if (ps.executeUpdate() == 0) throw new SoldOutException(); // no room that night
      }
    }
    String id = newId();
    try (PreparedStatement ps = c.prepareStatement(
        "INSERT INTO reservations (reservation_id, idempotency_key, guest_id, room_type_id, check_in, check_out, status, hold_expires_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, 'HELD', now() + interval '10 minutes') ON CONFLICT (idempotency_key) DO NOTHING")) {
      ps.setString(1, id); ps.setString(2, key); ps.setLong(3, guestId); ps.setLong(4, roomTypeId);
      ps.setDate(5, Date.valueOf(checkIn)); ps.setDate(6, Date.valueOf(checkIn.plusDays(nights)));
      if (ps.executeUpdate() == 0) throw new DuplicateException(); // a retry
    }
    c.commit();
    return id;
  } catch (Exception e) {
    c.rollback();
    throw e;
  }
}`,
          },
        ],
      },
      {
        title: 'Free expired holds',
        language: 'sql',
        source: `-- Runs every minute. Take the expired holds, mark them, and give each night back, all in one transaction.
-- FOR UPDATE SKIP LOCKED lets several workers run side by side without picking the same row.
WITH expired AS (
  UPDATE reservations SET status = 'EXPIRED'
  WHERE reservation_id IN (
    SELECT reservation_id FROM reservations
    WHERE status = 'HELD' AND hold_expires_at < now()
    ORDER BY hold_expires_at LIMIT 500
    FOR UPDATE SKIP LOCKED)
  RETURNING room_type_id, check_in, check_out
)
UPDATE room_inventory i SET reserved = reserved - 1
FROM expired e
WHERE i.room_type_id = e.room_type_id AND i.night >= e.check_in AND i.night < e.check_out;`,
      },
      {
        title: 'Confirm only a live hold',
        language: 'javascript',
        source: `// The webhook says "paid". Confirm only if the hold is still alive; otherwise the room may be sold to someone else.
async function onPaymentSucceeded(db, reservationId) {
  const res = await db.query(
    "UPDATE reservations SET status = 'CONFIRMED', hold_expires_at = NULL " +
    "WHERE reservation_id = $1 AND status = 'HELD' AND hold_expires_at > now()",
    [reservationId]
  )
  if (res.rowCount === 0) await refund(reservationId) // too late, or already confirmed
}`,
      },
    ],
    related: ['Ticket booking', 'Payment system', 'Idempotent payments', 'Locking', 'Proximity service'],
  },
  simulator,
}
