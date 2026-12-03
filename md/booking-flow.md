# Complete End-to-End Guide: Booking, Payment & Inventory Architecture

## Context

This document is a deep-dive guide into the three core microservices (booking-service, payment-service, inventory-service) and their frontend integration. These services implement an **industry-grade distributed booking system** using the **Saga Orchestration Pattern**, **distributed locking**, **event-driven architecture (Kafka)**, and **optimistic concurrency control**. The goal is to explain every step sequentially — what happens first, what calls what, and how failures are handled — so you can understand every line of code.

---

## Table of Contents

1. [High-Level Architecture & Data Flow](#1-high-level-architecture--data-flow)
2. [Service Responsibilities](#2-service-responsibilities)
3. [The Complete Booking Lifecycle (Step by Step)](#3-the-complete-booking-lifecycle)
4. [The Complete Payment Lifecycle](#4-the-complete-payment-lifecycle)
5. [Inventory Service Deep Dive](#5-inventory-service-deep-dive)
6. [Frontend Flow (User's Perspective)](#6-frontend-flow)
7. [Failure Scenarios & Rollback Mechanisms](#7-failure-scenarios--rollback)
8. [Webhooks vs Alternatives](#8-webhooks-vs-alternatives)
9. [Segment Booking (Partial Journey)](#9-segment-booking)
10. [Key Patterns & Why They Matter](#10-key-patterns)

---

## 1. High-Level Architecture & Data Flow

```
┌─────────────────────────────────────────────────────────────────────────┐
│                           FRONTEND (React)                              │
│  Seat Selection → Passenger Form → Payment (Razorpay Modal) → Status   │
└──────────┬──────────────────────────────────────┬───────────────────────┘
           │ HTTP (via API Gateway)                │
           ▼                                       ▼
┌──────────────────┐    HTTP (internal)    ┌──────────────────┐
│  BOOKING SERVICE │──────────────────────▶│ INVENTORY SERVICE│
│    (Port 4005)   │    holdSeats()        │   (Port 4004)    │
│                  │    confirmSeats()     │                  │
│  Orchestrator    │    releaseSeats()     │  Seat State Mgr  │
│  (Saga Pattern)  │◀────────────────────  │                  │
│                  │                       └────────┬─────────┘
│                  │    HTTP (internal)              │
│                  │──────────────────────▶┌─────────┴────────┐
│                  │    createOrder()      │ PAYMENT SERVICE  │
│                  │    initiateRefund()   │   (Port 4006)    │
│                  │◀─────────────────────│                  │
└────────┬─────────┘                      │  Razorpay GW     │
         │                                └──────┬───────────┘
         │            KAFKA BUS                   │
         │  ┌─────────────────────────────┐       │
         │  │  payment.success  ──────────┼──▶ booking-service consumes
         │  │  payment.failed   ──────────┼──▶ booking-service consumes
         │  │  booking.confirmed ─────────┼──▶ search/notification consumes
         │  │  booking.cancelled ─────────┼──▶ notification consumes
         │  │  booking.failed    ─────────┼──▶ notification consumes
         │  │  schedule.created  ─────────┼──▶ inventory-service consumes
         │  │  schedule.cancelled ────────┼──▶ inventory-service + booking consumes
         │  └─────────────────────────────┘
         │
    ┌────┴─────┐
    │  REDIS   │  Distributed seat locks (Lua scripts)
    └──────────┘
    ┌──────────┐
    │PostgreSQL│  Each service has its OWN database (isolation)
    └──────────┘
```

### Key Architectural Principles

1. **Each service owns its own database** — no shared tables. Communication is via HTTP (synchronous) or Kafka (asynchronous).
2. **Booking-service is the orchestrator** — it coordinates the entire booking saga, calling inventory and payment services.
3. **Kafka decouples services** — payment-service publishes events; booking-service reacts. No direct callback needed.
4. **Redis provides distributed locks** — prevents two users from booking the same seat simultaneously.
5. **Idempotency everywhere** — every critical operation can be safely retried without side effects.

---

## 2. Service Responsibilities

| Service | Responsibility | Database Tables |
|---------|---------------|-----------------|
| **booking-service** | Orchestrates the entire booking saga. Creates bookings, manages state transitions, handles cancellation/expiry, compensates on failure. | Booking, BookingSeat, Passenger, SagaLog, IdempotencyRecord |
| **payment-service** | Manages payment orders via Razorpay. Handles webhooks, signature verification, refunds. Publishes payment events. | PaymentOrder, Refund, PaymentAuditLog, IdempotencyRecord |
| **inventory-service** | Manages seat availability. Locks/unlocks/confirms seats. Handles segment-based booking. Cleans up expired locks. | ScheduleInventory, SeatInventory, SeatSegmentLock, RouteStop, IdempotencyRecord |

---

## 3. The Complete Booking Lifecycle (Step by Step)

Let's walk through the ENTIRE journey, starting from when a user selects seats.

### STEP 1: User Selects Seats on Frontend

**Files involved:**
- `frontend/src/components/seats/SeatTile.jsx`
- `frontend/src/store/booking.store.js`
- `frontend/src/api/inventory.api.js`

**What happens:**

1. User searches for a train and selects one. The frontend stores the train, scheduleId, fromStation, and toStation in the Zustand booking store (`booking.store.js`).

2. Frontend calls `inventoryApi.getSeats(scheduleId, { fromSeq, toSeq })` to fetch seat availability. This hits:
   ```
   GET /inventory/schedules/:scheduleId/seats?fromSeq=1&toSeq=4
   ```

3. Inventory-service returns each seat with both `status` (overall) and `segmentStatus` (availability for THIS specific segment). For example:
   ```json
   {
     "seatId": "seat-1",
     "seatNumber": "A1",
     "status": "LOCKED",           // overall: someone locked it for segment 2-5
     "segmentStatus": "AVAILABLE", // but for YOUR segment 1-4, it might still be available
     "seatType": "AC_3_TIER",
     "price": 1500
   }
   ```

4. Each `SeatTile` component checks `segmentStatus` first (if present), then falls back to `status`. Green = available, Red = booked, Yellow = locked.

5. When user clicks an available seat, `toggleSeat(seat)` in the booking store adds it to `selectedSeats` Map. Clicking again removes it.

6. The `SelectionSummary` component shows selected count and total price at the bottom, with a "Proceed to Booking" button.

### STEP 2: User Fills Passenger Details

**Files involved:**
- `frontend/src/components/booking/PassengerForm.jsx`
- `frontend/src/components/booking/BookingSummary.jsx`

1. User navigates to `/booking` page.
2. `BookingSummary` shows train details and selected seats with prices.
3. `PassengerForm` renders one form per selected seat — fields: Full Name, Age (1-120), Gender.
4. User fills in all passenger details and clicks "Confirm and Pay".

### STEP 3: Frontend Creates Booking (The Critical Moment)

**File:** `frontend/src/components/booking/PaymentButton.jsx`

When the user clicks "Confirm and Pay", here's EXACTLY what happens:

```javascript
// PaymentButton.jsx - onClick handler
const idempotencyKey = crypto.randomUUID(); // Generate unique key

const booking = await bookingApi.create({
  scheduleId,
  seatIds: Array.from(selectedSeats.keys()),
  passengers: passengers.map((p, i) => ({
    name: p.name,
    age: p.age,
    gender: p.gender,
    seatId: seatIds[i]
  })),
  idempotencyKey,
  // SEGMENT BOOKING PARAMS:
  fromStationId: fromStation.stationId,
  toStationId: toStation.stationId,
  fromSeq: fromStation.sequenceNumber,
  toSeq: toStation.sequenceNumber
});
```

This sends `POST /bookings/bookings` to the API gateway, which forwards to booking-service.

### STEP 4: Booking Service Creates the Booking (Backend)

**File:** `booking-service/src/services/booking.service.js` — `createBooking()` (lines 48-233)

This is the most complex function. Let's go through it step by step:

#### 4a. Input Validation
```
- Validates: scheduleId, seatIds, passengers, idempotencyKey exist
- If segment booking: validates fromSeq < toSeq
```

#### 4b. Idempotency Check
```javascript
const existing = await prisma.idempotencyRecord.findUnique({
  where: { eventKey: idempotencyKey }
});
if (existing) return existing.response; // Return cached response
```
**Why?** If the user's network glitches and the request is sent twice, we don't create two bookings. The second request gets the cached response from the first.

#### 4c. Validate Inventory (HTTP call to inventory-service)
```javascript
// Call 1: Check schedule is active
const availability = await inventoryClient.getAvailability(scheduleId);
// → GET /inventory/schedules/:scheduleId/availability
// Throws if schedule is not ACTIVE or has departed

// Call 2: Get seat details with segment params
const seats = await inventoryClient.getSeats(scheduleId, { fromSeq, toSeq });
// → GET /inventory/schedules/:scheduleId/seats?fromSeq=1&toSeq=4

// Validate every requested seat exists and is available
for (const seatId of seatIds) {
  const seat = seatsMap.get(seatId);
  if (!seat) throw NotFoundError('Seat not found');
  const status = seat.segmentStatus || seat.status;  // Segment status takes priority!
  if (status !== 'AVAILABLE') throw ConflictError('Seat unavailable');
}
```

#### 4d. Acquire Distributed Locks (Redis)

**File:** `booking-service/src/utils/distributedLock.js`

```javascript
// Sort seatIds alphabetically — CRITICAL for deadlock prevention
const sortedSeatIds = [...seatIds].sort();

// Generate unique lock value
const lockValue = `${bookingId}:${Date.now()}`;

// Acquire ALL locks atomically using Redis Lua script
const acquired = await acquireSeatLocks(scheduleId, sortedSeatIds, lockValue, ttl, fromSeq, toSeq);
```

**The Lua Script (ACQUIRE_SCRIPT)** — This is the magic:
```lua
-- For each seat, try to SET the lock key with NX (only if not exists) and EX (expiry)
-- Key format: booking:lock:seat:{scheduleId}:{seatId}:{fromSeq}:{toSeq}
for i, key in ipairs(KEYS) do
  local ok = redis.call('SET', key, ARGV[1], 'NX', 'EX', ARGV[2])
  if not ok then
    -- ROLLBACK: delete all previously acquired locks
    for j = 1, i - 1 do
      redis.call('DEL', KEYS[j])
    end
    return 0  -- Failed: at least one seat is locked
  end
end
return 1  -- Success: ALL seats locked
```

**Why Lua script?** Redis executes Lua atomically — no other command can run between the iterations. This gives us **all-or-nothing** lock acquisition. Either ALL seats get locked, or NONE do (and we clean up).

**Why sort seatIds?** If User A tries to lock [seat2, seat1] and User B tries [seat1, seat2] simultaneously, without sorting they could deadlock. Sorting ensures both try seat1 first, then seat2.

**Why include fromSeq:toSeq in the key?** For segment booking. If User A books Seat S1 for stations 1→3, and User B books Seat S1 for stations 4→6, they get DIFFERENT lock keys:
- `booking:lock:seat:schedule1:S1:1:3`
- `booking:lock:seat:schedule1:S1:4:6`

No conflict! Both proceed.

If the lock acquisition fails (returns 0), a `ConflictError` is thrown and the booking is rejected.

#### 4e. Create Booking in Database
```javascript
const booking = await prisma.booking.create({
  data: {
    id: bookingId,
    userId,
    scheduleId,
    status: 'PENDING',        // Initial status
    totalAmount,
    seatCount: seatIds.length,
    version: 0,                // Optimistic lock counter
    lockExpiresAt: new Date(Date.now() + BOOKING_TTL_SECONDS * 1000), // 600s = 10 min
    idempotencyKey,
    fromStationId, toStationId, fromSeq, toSeq,  // Segment params
    seats: { create: seatRecords },       // BookingSeat rows
    passengers: { create: passengerRecords } // Passenger rows
  }
});
```

#### 4f. SAGA STEP 1: Hold Seats (HTTP call to inventory-service)

**File:** `booking-service/src/services/saga.service.js` — `executeHoldSeats()`

```javascript
// 1. Create SagaLog entry: step=HOLD_SEATS, status=PENDING
await prisma.sagaLog.create({ ... });

// 2. Call inventory service
await inventoryClient.holdSeats(scheduleId, seatIds, userId, ttl, fromSeq, toSeq);
// → POST /inventory/seats/lock
// Body: { scheduleId, seatIds, userId, ttlSeconds, fromSeq, toSeq }

// 3. Update SagaLog: status=COMPLETED
// 4. Update Booking: status = SEATS_HELD, version: 0 → 1
```

**What happens in inventory-service** (`inventory.service.js` — `lockSeats()`):
- Validates schedule is ACTIVE
- Starts a DB transaction with `FOR UPDATE NOWAIT` on seat rows
- For segment booking: checks for overlapping SeatSegmentLock rows
- Creates SeatSegmentLock entries with status=LOCKED
- Updates seat metadata (lockedBy, lockedAt, lockExpiresAt)
- Recomputes seat statuses from all segment locks
- Recounts aggregate availability
- Publishes `SEAT_AVAILABILITY_UPDATED` event to Kafka

#### 4g. SAGA STEP 2: Create Payment (HTTP call to payment-service)

**File:** `booking-service/src/services/saga.service.js` — `executeCreatePayment()`

```javascript
// 1. Create SagaLog entry: step=CREATE_PAYMENT, status=PENDING

// 2. Call payment service with idempotency key
const paymentOrder = await paymentClient.createPaymentOrder(
  bookingId, amount, userId, `${bookingId}-payment`
);
// → POST /payments/orders
// Body: { bookingId, amount, userId, idempotencyKey }

// 3. Returns: { paymentOrderId, gatewayOrderId, keyId, amount, currency }
// 4. Update SagaLog: status=COMPLETED
// 5. Update Booking: paymentOrderId, status = PAYMENT_PENDING, version: 1 → 2
```

**What happens in payment-service** (`payment.service.js` — `createPaymentOrder()`):
- Checks IdempotencyRecord (prevents duplicate orders)
- Calls Razorpay API: `razorpay.orders.create({ amount: amountInPaise, currency: 'INR', receipt: bookingId })`
- Creates PaymentOrder in DB with status=CREATED
- Creates PaymentAuditLog entry: action=ORDER_CREATED
- Caches response in IdempotencyRecord
- Returns paymentOrderId, gatewayOrderId, and Razorpay keyId (needed by frontend to open checkout)

#### 4h. Return Response to Frontend

The booking-service returns:
```json
{
  "booking": {
    "id": "booking-uuid",
    "status": "PAYMENT_PENDING",
    "totalAmount": 3000,
    "seats": [...],
    "passengers": [...]
  },
  "paymentOrder": {
    "paymentOrderId": "payment-uuid",
    "gatewayOrderId": "order_RazorpayXYZ",
    "keyId": "rzp_test_xxxxx",
    "amount": 3000,
    "currency": "INR"
  }
}
```

### STEP 5: Frontend Opens Razorpay Checkout

**File:** `frontend/src/components/booking/PaymentButton.jsx`

```javascript
// 1. Load Razorpay SDK dynamically
await loadRazorpayScript();
// Injects <script src="https://checkout.razorpay.com/v1/checkout.js">

// 2. Open checkout modal
openRazorpayCheckout({
  keyId: paymentOrder.keyId,           // Razorpay public key
  orderId: paymentOrder.gatewayOrderId, // Razorpay order ID
  amount: paymentOrder.amount,
  currency: paymentOrder.currency,
  onSuccess: (response) => {
    // response = { razorpay_payment_id, razorpay_order_id, razorpay_signature }
    verifyPayment(booking.id, response);
  },
  onDismiss: () => { /* user closed modal */ },
  onFailure: (error) => { /* payment failed in modal */ }
});
```

**What the user sees:** A Razorpay popup asking for card/UPI/netbanking details.

### STEP 6: Payment Processing (Two Parallel Paths)

When the user completes payment in Razorpay, TWO things happen simultaneously:

```
┌─────────────────┐
│ Razorpay Server  │
└──────┬──────┬────┘
       │      │
       │      │  Path A: Client-side callback (immediate)
       │      └──────────────────────────────────────────┐
       │                                                  ▼
       │  Path B: Webhook (async, may arrive later)  ┌────────────┐
       └─────────────────────────────────────────────▶│  Frontend   │
                                                      │  Calls     │
       ┌──────────────────┐                           │  /verify   │
       │ POST /webhooks/  │                           └────────────┘
       │   razorpay       │
       └──────────────────┘
```

**Path A: Client-Side Verification** (faster, initiated by frontend)

1. Razorpay calls the `onSuccess` callback with `{ razorpay_payment_id, razorpay_order_id, razorpay_signature }`
2. Frontend calls `bookingApi.verifyPayment(bookingId, response)` → `POST /bookings/bookings/:id/verify-payment`
3. Booking-service forwards to payment-service: `POST /payments/orders/:paymentOrderId/verify`

**In payment-service** (`payment.service.js` — `verifyAndCapturePayment()`, lines 261-364):
```javascript
// 1. Load PaymentOrder
const order = await prisma.paymentOrder.findUnique({ where: { id: paymentOrderId } });

// 2. Idempotency: already captured? Return success.
if (order.status === 'CAPTURED') return { status: 'CAPTURED' };

// 3. Verify Razorpay signature
//    Formula: HMAC-SHA256(gatewayOrderId + "|" + gatewayPaymentId, keySecret)
const isValid = gateway.verifyPaymentSignature(
  order.gatewayOrderId, gatewayPaymentId, gatewaySignature
);
// Uses crypto.timingSafeEqual() to prevent timing attacks

// 4. If INVALID: mark as FAILED, publish PAYMENT_FAILED
if (!isValid) {
  await prisma.paymentOrder.update({ status: 'FAILED', failureReason: 'Invalid signature' });
  await producer.publishPaymentFailed(paymentOrderId, bookingId, 'Invalid signature');
  throw UnauthorizedError('Signature verification failed');
}

// 5. If VALID: mark as CAPTURED
await prisma.paymentOrder.update({
  status: 'CAPTURED',
  gatewayPaymentId,
  gatewaySignature,
  version: { increment: 1 }
});

// 6. Audit log
await prisma.paymentAuditLog.create({ action: 'SIGNATURE_VERIFIED', ... });

// 7. Publish PAYMENT_SUCCESS to Kafka
await producer.publishPaymentSuccess(paymentOrderId, bookingId, gatewayPaymentId, amount);
// → Topic: payment.success
// → Message: { paymentOrderId, bookingId, gatewayPaymentId, amount, capturedAt }
```

**Path B: Webhook** (Razorpay sends this independently)

**File:** `payment-service/src/controllers/webhook.controller.js` + `payment.service.js`

```javascript
// 1. Razorpay POSTs to /webhooks/razorpay with:
//    - Header: x-razorpay-signature (HMAC-SHA256 of raw body)
//    - Body: { event: "payment.captured", payload: { payment: { entity: { ... } } } }

// 2. CRITICAL: Route uses express.raw() to get raw body for signature verification
//    (JSON parsing would alter the bytes, breaking signature check)

// 3. Verify webhook signature
const isValid = gateway.verifyWebhookSignature(rawBody, req.headers['x-razorpay-signature']);
// Formula: HMAC-SHA256(rawBody, webhookSecret)
if (!isValid) return res.status(400).json({ error: 'Invalid signature' });

// 4. Route based on event type:
//    "payment.captured" → handlePaymentCaptured()
//    "payment.failed"   → handlePaymentFailed()
//    "refund.processed"  → handleRefundProcessed()
```

**handlePaymentCaptured()** (lines 146-184):
```javascript
// Idempotency: If already CAPTURED (by Path A), return immediately
if (order.status === 'CAPTURED') return { status: 'already_processed' };

// Update: CREATED → CAPTURED
// Publish PAYMENT_SUCCESS to Kafka (same as Path A)
```

**Why both paths?** Redundancy! If the client-side verification fails (network issue, user closes browser), the webhook still arrives and processes the payment. If both arrive, idempotency ensures only the first one takes effect.

### STEP 7: Booking Service Confirms the Booking

**File:** `booking-service/src/kafka/consumer/booking.consumer.js` + `booking.service.js`

The booking-service's Kafka consumer is subscribed to `payment.success`. When the PAYMENT_SUCCESS message arrives:

```javascript
// Consumer receives: { paymentOrderId, bookingId, gatewayPaymentId, amount }

// Calls:
await bookingService.handlePaymentSuccess(paymentOrderId, gatewayPaymentId, amount);
```

**handlePaymentSuccess()** (lines 237-341):

```javascript
// 1. Find booking by paymentOrderId
const booking = await prisma.booking.findFirst({ where: { paymentOrderId } });

// 2. Idempotency: If already CONFIRMED, return
if (booking.status === 'CONFIRMED') return;

// 3. CAS (Compare-And-Swap) — Optimistic Lock
//    Try to update ONLY if version hasn't changed
const result = await prisma.booking.updateMany({
  where: { id: booking.id, version: booking.version },
  data: { status: 'CONFIRMING', version: { increment: 1 } }
});
if (result.count === 0) throw new StaleStateError();
// Why? Another process (expiry job, cancel request) might have
// already changed this booking. CAS prevents conflicts.

// 4. SAGA STEP 3: Confirm Seats in inventory
await saga.executeConfirmSeats(booking, seatIds, fromSeq, toSeq);
// → POST /inventory/seats/confirm
// Body: { scheduleId, seatIds, userId, bookingId, fromSeq, toSeq }

// What inventory does:
//   - Starts transaction with FOR UPDATE NOWAIT
//   - For segment booking: updates SeatSegmentLock status LOCKED → BOOKED
//   - Recomputes seat statuses
//   - Recounts aggregates (available--, booked++)
//   - Publishes SEAT_AVAILABILITY_UPDATED

// 5. Final status update
await prisma.booking.updateMany({
  where: { id: booking.id, version: booking.version + 1 },
  data: { status: 'CONFIRMED', version: { increment: 1 } }
});
// CONFIRMING → CONFIRMED

// 6. Force-release Redis locks (they served their purpose)
await forceReleaseSeatLocks(scheduleId, seatIds, fromSeq, toSeq);

// 7. Publish BOOKING_CONFIRMED to Kafka
await producer.publishBookingConfirmed({
  bookingId, userId, scheduleId, seats, passengers, totalAmount
});
// Consumed by: search-service (update availability cache), notification-service (email/SMS)
```

**The booking is now CONFIRMED.** The user can see it on their bookings page.

### STEP 8: Status Polling on Frontend

**File:** `frontend/src/components/booking/BookingStatusPoller.jsx`

While all the Kafka processing happens in the background, the frontend polls:
```javascript
// Polls GET /bookings/bookings/:id every few seconds
// Shows status-specific messages:
//   PENDING        → "Creating your booking..."
//   SEATS_HELD     → "Seats reserved, processing payment..."
//   PAYMENT_PENDING → "Waiting for payment confirmation..."
//   CONFIRMING     → "Confirming your booking..."
//   CONFIRMED      → "Booking confirmed!" (stops polling)
```

---

## 4. The Complete Payment Lifecycle

### Payment State Machine

```
                    ┌──────────────────────────────────────────────┐
                    │                                              │
    ┌───────────┐   │   ┌──────────┐     ┌──────────────────┐     │
    │  CREATED  │───┴──▶│ CAPTURED │────▶│ REFUND_INITIATED │─────┤
    │           │       │          │     │                  │     │
    └─────┬─────┘       └──────────┘     └────────┬─────────┘     │
          │                                       │               │
          │                              ┌────────▼─────────┐     │
          │                              │    REFUNDED      │     │
          │                              └──────────────────┘     │
          │                              ┌────────────────────┐   │
          │                              │PARTIALLY_REFUNDED  │───┘
          ▼                              └────────────────────┘
    ┌───────────┐
    │  FAILED   │
    └───────────┘
```

### Method-by-Method Execution Order

**A. Creating a Payment Order**

| Step | Method | File | What it does |
|------|--------|------|-------------|
| 1 | `createPaymentOrder()` controller | `payment.controller.js` | Extracts bookingId, amount, userId, idempotencyKey from body |
| 2 | `createPaymentOrder()` service | `payment.service.js:28` | Checks IdempotencyRecord for `payment-order:${key}` |
| 3 | `gateway.createOrder()` | `razorpay.gateway.js` | Calls Razorpay API: `orders.create({ amount * 100, currency, receipt })` |
| 4 | `prisma.paymentOrder.create()` | `payment.service.js:55` | Inserts DB row: status=CREATED, stores gatewayOrderId |
| 5 | `prisma.paymentAuditLog.create()` | `payment.service.js:68` | Audit: action=ORDER_CREATED, stores raw Razorpay response |
| 6 | `prisma.idempotencyRecord.create()` | `payment.service.js:75` | Caches response for duplicate detection |

**B. Verifying Payment (Client-Side Path)**

| Step | Method | File | What it does |
|------|--------|------|-------------|
| 1 | `verifyAndCapturePayment()` controller | `payment.controller.js` | Extracts gatewayPaymentId, gatewaySignature |
| 2 | `verifyAndCapturePayment()` service | `payment.service.js:261` | Loads PaymentOrder, checks if already CAPTURED |
| 3 | `gateway.verifyPaymentSignature()` | `razorpay.gateway.js` | HMAC-SHA256(orderId\|paymentId, keySecret) with timing-safe compare |
| 4 | Audit log | `payment.service.js:310` | SIGNATURE_VERIFIED or SIGNATURE_VERIFICATION_FAILED |
| 5 | `prisma.paymentOrder.update()` | `payment.service.js:323` | status: CREATED → CAPTURED, store gatewayPaymentId |
| 6 | `producer.publishPaymentSuccess()` | `payment.producer.js` | Kafka topic: payment.success |

**C. Webhook Processing**

| Step | Method | File | What it does |
|------|--------|------|-------------|
| 1 | `handleWebhook()` controller | `webhook.controller.js` | Gets raw body + signature header |
| 2 | `gateway.verifyWebhookSignature()` | `razorpay.gateway.js` | HMAC-SHA256(rawBody, webhookSecret) |
| 3 | `processWebhook()` service | `payment.service.js:89` | Parses event type, routes to handler |
| 4a | `handlePaymentCaptured()` | `payment.service.js:146` | CREATED → CAPTURED, publish PAYMENT_SUCCESS |
| 4b | `handlePaymentFailed()` | `payment.service.js:186` | CREATED → FAILED, publish PAYMENT_FAILED |
| 4c | `handleRefundProcessed()` | `payment.service.js:222` | Update Refund to COMPLETED, recalc PaymentOrder status |

**D. Refund Processing**

| Step | Method | File | What it does |
|------|--------|------|-------------|
| 1 | `initiateRefund()` service | `payment.service.js:368` | Check IdempotencyRecord for `refund:${key}` |
| 2 | Validate | `payment.service.js:385` | Status must be CAPTURED or PARTIALLY_REFUNDED |
| 3 | Calculate | `payment.service.js:395` | Sum existing refunds, verify `total + new <= original` |
| 4 | `gateway.initiateRefund()` | `razorpay.gateway.js` | Razorpay API: `payments.refund(paymentId, { amount * 100 })` |
| 5 | `prisma.refund.create()` | `payment.service.js:420` | status=INITIATED, store gatewayRefundId |
| 6 | `prisma.paymentOrder.update()` | `payment.service.js:432` | status → REFUND_INITIATED |
| 7 | Audit log | `payment.service.js:440` | action=REFUND_INITIATED |
| 8 | *(Later)* Webhook: refund.processed | — | Refund INITIATED → COMPLETED, PaymentOrder → REFUNDED |

### Gateway Abstraction (Factory Pattern)

```
                    ┌───────────────────┐
                    │ BasePaymentGateway│  (Abstract)
                    │ - createOrder()   │
                    │ - verifySignature()│
                    │ - initiateRefund()│
                    └────────┬──────────┘
                             │
              ┌──────────────┴──────────────┐
              │                             │
    ┌─────────┴─────────┐       ┌───────────┴──────────┐
    │ RazorpayGateway   │       │  StripeGateway       │
    │ (implemented)     │       │  (future, just add   │
    │                   │       │  implementation +    │
    │                   │       │  factory entry)      │
    └───────────────────┘       └──────────────────────┘
```

**File:** `payment-service/src/services/gateways/gateway.factory.js`
```javascript
function createGateway() {
  switch (config.PAYMENT_GATEWAY) {
    case 'razorpay': return new RazorpayGateway(keyId, keySecret, webhookSecret);
    // case 'stripe': return new StripeGateway(...);
    default: throw new Error('Unknown gateway');
  }
}
// Singleton: creates once, reuses across requests
```

**Why this pattern matters in industry?** You can switch payment gateways without changing any business logic. Just implement the interface and update the env var.

---

## 5. Inventory Service Deep Dive

### How Inventory Gets Initialized

The inventory-service doesn't create schedules — the admin/schedule service does. When a new train schedule is created, it publishes a `SCHEDULE_CREATED` Kafka event. The inventory-service consumes it:

**File:** `inventory-service/src/kafka/consumer/inventory.consumer.js`

```
SCHEDULE_CREATED event → initializeInventory()
  → Create ScheduleInventory (totalSeats, available=totalSeats, locked=0, booked=0)
  → Create SeatInventory rows for each seat (status=AVAILABLE)
  → Create RouteStop rows for each station in the route
  → Publish SEAT_AVAILABILITY_UPDATED
```

### Core Operations

**1. Lock Seats** (`lockSeats()` — called by booking-service during HOLD_SEATS saga step)

```
POST /inventory/seats/lock
{
  scheduleId, seatIds, userId, ttlSeconds,
  fromSeq, toSeq  // optional: for segment booking
}
```

Execution:
```
1. Validate schedule is ACTIVE
2. Start transaction:
   a. SELECT seats FOR UPDATE NOWAIT  ← Pessimistic lock (fail-fast, no waiting)
   b. If segment booking:
      - Check for overlapping SeatSegmentLock (fromSeq < existing.toSeq AND toSeq > existing.fromSeq)
      - If overlap found → throw ConflictError(SEATS_UNAVAILABLE)
      - Create SeatSegmentLock rows (status=LOCKED, lockExpiresAt)
   c. If full journey:
      - Check all seats are AVAILABLE
      - Update seats: status=LOCKED, lockedBy, lockedAt, lockExpiresAt
   d. Recompute seat statuses from segment locks
   e. Recount schedule aggregates from actual seat rows
3. Publish SEAT_AVAILABILITY_UPDATED
```

**Why `FOR UPDATE NOWAIT`?** This is a pessimistic lock — if another transaction already holds the row lock, we DON'T wait. We fail immediately with an error. This prevents slow cascading waits and gives fast feedback.

**Why recount instead of increment/decrement?** Arithmetic updates (`available -= 1`) can drift if a transaction fails halfway. Recounting from actual rows is always correct:
```sql
SELECT
  COUNT(*) FILTER (WHERE status = 'AVAILABLE') as available,
  COUNT(*) FILTER (WHERE status = 'LOCKED') as locked,
  COUNT(*) FILTER (WHERE status = 'BOOKED') as booked
FROM SeatInventory WHERE scheduleId = ?
```

**2. Release Seats** (`releaseSeats()` — called when booking fails or is cancelled before payment)

```
POST /inventory/seats/unlock
{
  scheduleId, seatIds, userId, fromSeq, toSeq
}
```

Execution:
```
1. Start transaction with FOR UPDATE NOWAIT
2. If segment booking:
   - Delete matching SeatSegmentLock rows (by scheduleId, seatId, fromSeq, toSeq, lockedBy)
3. If full journey:
   - Update seats: status=AVAILABLE, clear lockedBy/lockedAt/lockExpiresAt
4. Recompute seat statuses
5. Recount aggregates
6. Publish SEAT_AVAILABILITY_UPDATED
```

**3. Confirm Seats** (`confirmSeats()` — called after payment success)

```
POST /inventory/seats/confirm
{
  scheduleId, seatIds, userId, bookingId, fromSeq, toSeq
}
```

Execution:
```
1. Start transaction with FOR UPDATE NOWAIT
2. If segment booking:
   - Update SeatSegmentLock: status=LOCKED → BOOKED, set bookingId
   - Recompute seat statuses (if all segment locks for a seat are BOOKED → seat is BOOKED)
3. If full journey:
   - Update seats: status=LOCKED → BOOKED, set bookingId, clear lock metadata
4. Recount aggregates (locked--, booked++)
5. Publish SEAT_AVAILABILITY_UPDATED
```

**4. Cancel Booking** (`cancelBooking()` — called when confirmed booking is cancelled)

```
POST /inventory/seats/cancel-booking
{
  scheduleId, bookingId, userId
}
```

Execution:
```
1. Find all seats/segment locks with this bookingId
2. For segment booking:
   - Delete matching SeatSegmentLock rows
3. For full journey:
   - Update seats: status=AVAILABLE, clear bookingId and lock metadata
4. Recompute + recount
5. Publish SEAT_AVAILABILITY_UPDATED
```

### Lock Expiry Background Job

**File:** `inventory-service/src/utils/lockExpiry.js`

```
Runs every 60 seconds (configurable)
│
├── Acquire PostgreSQL advisory lock (pg_try_advisory_lock(800001))
│   └── Only ONE instance across all replicas runs this
│
├── Clean expired segment locks:
│   ├── Find SeatSegmentLock WHERE status=LOCKED AND lockExpiresAt < NOW()
│   ├── Delete them
│   ├── Recompute affected seat statuses
│   └── Publish availability updates
│
└── Clean expired full-journey locks:
    ├── Find SeatInventory WHERE status=LOCKED AND lockExpiresAt < NOW()
    ├── Update to AVAILABLE
    ├── Recount aggregates
    └── Publish availability updates
```

**Why advisory lock instead of Redis?** The inventory-service uses PostgreSQL, not Redis. Advisory locks are PostgreSQL's built-in distributed lock mechanism — perfect for leader election among service replicas.

---

## 6. Frontend Flow (User's Perspective)

### Complete User Journey

```
┌──────────────────────────────────────────────────────────────────┐
│  1. SEARCH: User searches for trains (date, from, to)           │
│     → Search results show available seat counts (from inventory)│
├──────────────────────────────────────────────────────────────────┤
│  2. SELECT TRAIN: User picks a train                            │
│     → Store: selectedTrain, scheduleId, fromStation, toStation  │
│     → API: GET /inventory/schedules/:id/seats?fromSeq&toSeq    │
│     → Renders seat grid with color-coded availability           │
├──────────────────────────────────────────────────────────────────┤
│  3. SELECT SEATS: User clicks available seats (green)           │
│     → Zustand store: selectedSeats Map updated                  │
│     → Bottom bar shows: "2 seats selected | ₹3000 | Proceed"   │
├──────────────────────────────────────────────────────────────────┤
│  4. PASSENGER DETAILS: User fills forms (1 per seat)            │
│     → React Hook Form with validation                           │
│     → Fields: Name, Age, Gender per passenger                   │
├──────────────────────────────────────────────────────────────────┤
│  5. CONFIRM & PAY: User clicks "Confirm and Pay"                │
│     → Frontend generates idempotencyKey (UUID)                  │
│     → POST /bookings with seats, passengers, segment params     │
│     → Backend: locks seats → holds in inventory → creates order │
│     → Returns: booking + paymentOrder (with gatewayOrderId)     │
├──────────────────────────────────────────────────────────────────┤
│  6. RAZORPAY MODAL: Opens automatically                         │
│     → Shows amount, payment options (card/UPI/netbanking)       │
│     → User enters card details and submits                      │
├──────────────────────────────────────────────────────────────────┤
│  7. PAYMENT RESULT:                                             │
│     → Success: Frontend calls /verify-payment with signature    │
│         → Backend verifies → publishes PAYMENT_SUCCESS          │
│         → Booking service confirms seats → BOOKING_CONFIRMED    │
│     → Failure: Razorpay closes modal, user sees booking detail  │
│         → Webhook arrives → publishes PAYMENT_FAILED            │
│         → Booking service releases seats → BOOKING_FAILED       │
├──────────────────────────────────────────────────────────────────┤
│  8. STATUS POLLING: BookingStatusPoller component                │
│     → Polls GET /bookings/:id every few seconds                 │
│     → Shows: "Confirming..." → "Confirmed!" with animation     │
├──────────────────────────────────────────────────────────────────┤
│  9. BOOKING DETAIL: Shows final confirmed booking               │
│     → Train info, seat numbers, passenger names, amount paid    │
│     → Cancel button available for confirmed bookings            │
└──────────────────────────────────────────────────────────────────┘
```

### Key Frontend Files

| File | Purpose |
|------|---------|
| `frontend/src/store/booking.store.js` | Zustand store: selectedTrain, selectedSeats, passengers, fromStation, toStation |
| `frontend/src/api/inventory.api.js` | getAvailability(), getSeats() with segment params |
| `frontend/src/api/booking.api.js` | create(), list(), getById(), verifyPayment(), cancel() |
| `frontend/src/components/seats/SeatTile.jsx` | Individual seat button with status coloring |
| `frontend/src/components/seats/SeatGrid.jsx` | Grid layout of all seats |
| `frontend/src/components/seats/SeatFilters.jsx` | Filter by seat type |
| `frontend/src/components/seats/AvailabilitySummary.jsx` | Shows real-time availability counts |
| `frontend/src/components/seats/SelectionSummary.jsx` | Bottom bar: selected seats + proceed button |
| `frontend/src/components/booking/PassengerForm.jsx` | Per-passenger form with validation |
| `frontend/src/components/booking/BookingSummary.jsx` | Review: train + seats + prices |
| `frontend/src/components/booking/PaymentButton.jsx` | Creates booking + opens Razorpay |
| `frontend/src/components/booking/BookingStatusPoller.jsx` | Polls booking status during processing |

---

## 7. Failure Scenarios & Rollback (Saga Compensation)

### The Saga Pattern Explained

The booking system uses the **Saga Orchestration Pattern**. A saga is a sequence of local transactions where each step has a corresponding **compensation** (undo) action:

```
FORWARD FLOW:                    COMPENSATION (REVERSE):
─────────────                    ───────────────────────
1. Hold Seats (inventory)    ←→  Release Seats (inventory)
2. Create Payment (payment)  ←→  Initiate Refund (payment)
3. Confirm Seats (inventory) ←→  Cancel Booking (inventory)
```

**File:** `booking-service/src/services/saga.service.js`

Each step is logged in the `SagaLog` table. If step N fails, we compensate steps N-1, N-2, ..., 1 in reverse order.

### Failure Scenario 1: Seats Already Locked (Redis Lock Fails)

```
User clicks "Confirm and Pay"
  → Booking service tries to acquire Redis locks
  → Lua script returns 0 (another user locked these seats)
  → ConflictError thrown: "One or more seats are currently locked"
  → NO saga steps executed, NO compensation needed
  → Response: 409 Conflict
  → Frontend shows: "These seats are no longer available"
```

### Failure Scenario 2: Hold Seats Fails (Inventory Service Down)

```
User clicks "Confirm and Pay"
  → Redis locks acquired ✓
  → Booking created in DB (PENDING) ✓
  → saga.executeHoldSeats() → HTTP call to inventory fails (timeout/500)
  → CATCH block executes:
    1. saga.compensateAll(booking, seatIds)
       → No steps to compensate (HOLD_SEATS itself failed)
    2. releaseSeatLocks() → Release Redis locks
    3. booking.status = FAILED, failureReason = "Hold seats failed"
  → Response: 500 Internal Server Error
  → Frontend shows: "Booking failed, please try again"
```

### Failure Scenario 3: Payment Creation Fails

```
  → Redis locks acquired ✓
  → Booking created (PENDING) ✓
  → saga.executeHoldSeats() ✓ → inventory locked seats
  → saga.executeCreatePayment() → payment service returns 500
  → CATCH block executes:
    1. saga.compensateAll(booking, seatIds):
       → compensateHoldSeats() → inventoryClient.releaseSeats()
       → Inventory releases locks, seats become AVAILABLE again
    2. releaseSeatLocks() → Release Redis locks
    3. booking.status = FAILED
  → Response: 500 Internal Server Error
```

### Failure Scenario 4: Payment Fails (User's Card Declined)

```
  → Booking created (PAYMENT_PENDING) ✓
  → Seats held in inventory ✓
  → Payment order created ✓
  → User enters card → Razorpay declines
  → Razorpay webhook: event="payment.failed"

  In payment-service:
  → handlePaymentFailed()
  → PaymentOrder: CREATED → FAILED, store failureReason="Card declined"
  → Publish PAYMENT_FAILED to Kafka

  In booking-service (consumer):
  → handlePaymentFailed(paymentOrderId)
  → Find booking by paymentOrderId
  → CAS: PAYMENT_PENDING → FAILED
  → saga.compensateHoldSeats() → inventoryClient.releaseSeats()
  → Release Redis locks
  → Publish BOOKING_FAILED to Kafka
  → Seats become available for other users
```

### Failure Scenario 5: User Closes Browser (Payment Never Completes)

```
  → Booking created (PAYMENT_PENDING) ✓
  → Seats held, payment order created ✓
  → User closes browser... 10 minutes pass...

  Booking Expiry Job (runs every 30 seconds):
  → Leader election via Redis SET NX EX
  → Query: WHERE lockExpiresAt < NOW() AND status IN (PENDING, SEATS_HELD, PAYMENT_PENDING)
  → Finds our booking (lockExpiresAt was set to now + 600s)
  → CAS: PAYMENT_PENDING → EXPIRED
  → saga.compensateAll():
    → compensateHoldSeats() → inventoryClient.releaseSeats()
  → Force-release Redis locks
  → Publish BOOKING_FAILED with reason='booking_timeout'
  → Seats freed for other users
```

### Failure Scenario 6: Confirmation Fails After Payment Success

```
  → Payment captured ✓
  → PAYMENT_SUCCESS consumed by booking-service
  → CAS: PAYMENT_PENDING → CONFIRMING ✓
  → saga.executeConfirmSeats() → inventory service returns 500

  → CATCH block:
    1. saga.compensateAll():
       → compensateConfirmSeats() → inventoryClient.cancelBooking()
       → compensateCreatePayment() → paymentClient.initiateRefund()
         (idempotencyKey: ${bookingId}-refund-compensation)
       → compensateHoldSeats() → inventoryClient.releaseSeats()
    2. booking.status = FAILED
    3. Release Redis locks
    4. Publish BOOKING_FAILED
    → User gets refund + sees booking failed
```

### Failure Scenario 7: User Cancels Confirmed Booking

```
  User clicks "Cancel Booking"
  → POST /bookings/:id/cancel

  In booking-service:
  → Validate: user owns booking, status is CONFIRMED
  → CAS: CONFIRMED → CANCELLING
  → inventoryClient.cancelBooking(scheduleId, bookingId, userId)
    → Inventory removes segment locks/booking references
    → Seats become available
  → paymentClient.initiateRefund(paymentOrderId, amount, 'user_cancelled', key)
    → Payment service calls Razorpay refund API
    → Refund status: INITIATED
  → booking.status = CANCELLED
  → Release Redis locks
  → Publish BOOKING_CANCELLED (includes refundAmount)

  Later, Razorpay webhook: event="refund.processed"
  → payment-service: Refund INITIATED → COMPLETED
  → PaymentOrder: REFUND_INITIATED → REFUNDED
  → Money returns to user's account (typically 5-7 business days)
```

### Failure Scenario 8: Train Schedule Cancelled

```
  Admin cancels entire schedule
  → Schedule service publishes SCHEDULE_CANCELLED

  In inventory-service:
  → cancelScheduleInventory()
  → ScheduleInventory: status=CANCELLED
  → All seats: status=CANCELLED
  → All segment locks cleaned up

  In booking-service (consumer):
  → handleScheduleCancellation(scheduleId)
  → Find ALL active bookings for this schedule
  → For each booking:
    → CAS to CANCELLED
    → Release Redis locks
    → If CONFIRMED + has paymentOrderId:
      → initiateRefund(idempotencyKey: ${bookingId}-schedule-cancel-refund)
    → Publish BOOKING_CANCELLED with reason='schedule_cancelled'
  → ALL passengers get refunds
```

---

## 8. Webhooks vs Alternatives

### What Are Webhooks?

Webhooks are HTTP callbacks — the payment gateway (Razorpay) sends an HTTP POST to YOUR server when an event occurs (payment captured, payment failed, refund processed). Your server must:
1. Verify the signature (prove it came from Razorpay)
2. Process the event
3. Return 200 OK

### How This Codebase Uses Webhooks

**File:** `payment-service/src/routes/webhook.route.js` + `payment-service/src/controllers/webhook.controller.js`

```
Razorpay Server
    │
    │ POST /webhooks/razorpay
    │ Headers: { x-razorpay-signature: "HMAC-SHA256 of body" }
    │ Body: { event: "payment.captured", payload: { payment: { entity: {...} } } }
    │
    ▼
Payment Service
    │
    ├── express.raw() middleware (get raw bytes for signature verification)
    ├── verifyWebhookSignature(rawBody, signature)  ← SECURITY CHECK
    ├── Parse JSON
    ├── Route to handler based on event type
    ├── Process (update DB, publish Kafka events)
    └── Return 200 OK (ALWAYS, even on internal errors, to prevent retries)
```

**Why `express.raw()`?** If you use `express.json()` (normal JSON parsing), the parser may alter whitespace/encoding, which changes the bytes. The HMAC signature was computed over the EXACT bytes Razorpay sent, so you need the raw bytes.

### Why This System Uses BOTH Webhooks AND Client-Side Verification

```
TWO PATHS TO PAYMENT CONFIRMATION:

Path A (Client-Side — Fast):
  Frontend → /verify-payment → verifySignature() → CAPTURED → publish PAYMENT_SUCCESS

Path B (Webhook — Reliable):
  Razorpay → /webhooks/razorpay → verifyWebhookSignature() → CAPTURED → publish PAYMENT_SUCCESS

IDEMPOTENCY ensures only the FIRST path to arrive takes effect.
The second path finds status=CAPTURED and returns "already_processed".
```

**Why both?**
- Path A is **faster** (user sees confirmation immediately)
- Path B is **more reliable** (works even if user closes browser after paying)
- Together they provide **both speed and reliability**

### Alternatives to Webhooks

| Approach | How It Works | Pros | Cons |
|----------|-------------|------|------|
| **Webhooks** (used here) | Gateway pushes events to your server | Real-time, no polling overhead | Need public endpoint, handle retries, verify signatures |
| **Polling** | Your server periodically checks payment status | Simpler, no public endpoint needed | Wasteful, delayed, doesn't scale well |
| **Long Polling** | Server holds connection until event occurs | More real-time than polling | Complex, connection management overhead |
| **WebSockets** | Persistent bidirectional connection | Real-time, efficient | Overkill for rare events, gateway support limited |
| **Server-Sent Events (SSE)** | Server pushes events over HTTP | Simpler than WebSockets | Gateway support very limited |

**Industry standard: Webhooks + client-side verification (what this codebase does).** Every major payment gateway (Stripe, Razorpay, PayPal, Square) uses webhooks as the primary notification mechanism.

### Webhook Security Deep Dive

**Signature Verification** (`razorpay.gateway.js`):

```javascript
// Client-side verification:
verifyPaymentSignature(orderId, paymentId, signature) {
  const body = `${orderId}|${paymentId}`;
  const expected = crypto.createHmac('sha256', this.keySecret)
    .update(body).digest('hex');
  return crypto.timingSafeEqual(
    Buffer.from(expected, 'utf-8'),
    Buffer.from(signature, 'utf-8')
  );
}

// Webhook verification:
verifyWebhookSignature(rawBody, signature) {
  const bodyStr = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf-8');
  const expected = crypto.createHmac('sha256', this.webhookSecret)
    .update(bodyStr).digest('hex');
  return crypto.timingSafeEqual(
    Buffer.from(expected, 'utf-8'),
    Buffer.from(signature, 'utf-8')
  );
}
```

**Why `timingSafeEqual`?** Normal string comparison (`===`) returns false as soon as it finds the first different character. An attacker can measure how long the comparison takes to guess characters one-by-one (timing attack). `timingSafeEqual` always takes the same time regardless of where strings differ.

---

## 9. Segment Booking (Partial Journey)

### What Is Segment Booking?

A train goes from Station A → B → C → D → E. A passenger can book:
- Full journey: A → E
- Partial journey (segment): B → D

The SAME physical seat can be used by different passengers on non-overlapping segments:
- Passenger 1: Seat S1, A → C (segments 1-3)
- Passenger 2: Seat S1, C → E (segments 3-5)

### How It Works Across All Layers

```
FRONTEND:
  booking.store.js stores: fromStation: { sequenceNumber: 1 }, toStation: { sequenceNumber: 3 }
  inventoryApi.getSeats(scheduleId, { fromSeq: 1, toSeq: 3 })
  bookingApi.create({ ..., fromStationId, toStationId, fromSeq: 1, toSeq: 3 })

BOOKING-SERVICE:
  distributedLock.js: Lock key = booking:lock:seat:{scheduleId}:{seatId}:{fromSeq}:{toSeq}
  → Different segments get different lock keys → no conflict!
  saga steps pass fromSeq/toSeq to all inventory calls

INVENTORY-SERVICE:
  SeatSegmentLock table: { seatId, fromSeq, toSeq, status: LOCKED/BOOKED }
  Overlap check: a.fromSeq < b.toSeq AND b.fromSeq < a.toSeq
  Seat status = aggregation of all segment locks

PAYMENT-SERVICE:
  Unaware of segments — just processes the payment amount
```

### Overlap Detection Example

```
Existing lock: Seat S1, fromSeq=2, toSeq=5

New request: Seat S1, fromSeq=1, toSeq=3
  Check: 1 < 5 AND 2 < 3 → TRUE → OVERLAP → CONFLICT!

New request: Seat S1, fromSeq=5, toSeq=7
  Check: 5 < 5 → FALSE → NO OVERLAP → ALLOWED!

New request: Seat S1, fromSeq=6, toSeq=8
  Check: 6 < 5 → FALSE → NO OVERLAP → ALLOWED!
```

---

## 10. Key Patterns & Why They Matter

### Pattern 1: Distributed Locking (Redis + Lua)

**Where:** `booking-service/src/utils/distributedLock.js`

**Problem:** Two users click "Book" for the same seat at the same millisecond.

**Solution:** Redis Lua script atomically acquires ALL seat locks or NONE.
- All-or-nothing prevents partial lock states
- Sorted keys prevent deadlocks
- TTL ensures locks don't last forever (safety net)
- Ownership tracking (bookingId in lock value) prevents releasing someone else's lock

### Pattern 2: Saga Orchestration with Compensation

**Where:** `booking-service/src/services/saga.service.js`

**Problem:** A booking involves 3 services. If step 2 fails, step 1 must be undone.

**Solution:** Each step has a compensating action. Steps are logged (SagaLog table). On failure, compensate in reverse order. The booking-service is the single orchestrator — no distributed coordination needed.

### Pattern 3: Optimistic Concurrency Control (CAS)

**Where:** `booking-service/src/services/booking.service.js` — `updateBookingStatus()`

**Problem:** Payment webhook and expiry job both try to update the same booking simultaneously.

**Solution:** `version` column. Update ONLY succeeds if `version === expected`. If another process changed it first, our update affects 0 rows → we know we lost the race and back off.

```javascript
const result = await prisma.booking.updateMany({
  where: { id: bookingId, version: expectedVersion },
  data: { status: newStatus, version: { increment: 1 } }
});
if (result.count === 0) throw new StaleStateError(); // Someone else got here first
```

### Pattern 4: Pessimistic Locking (FOR UPDATE NOWAIT)

**Where:** `inventory-service/src/services/inventory.service.js`

**Problem:** Two bookings try to lock overlapping seats in the database simultaneously.

**Solution:** `SELECT ... FOR UPDATE NOWAIT` acquires row-level exclusive locks. If another transaction holds the lock, it fails IMMEDIATELY (no waiting → no deadlocks → fast failure).

### Pattern 5: Idempotency at Every Layer

**Where:** Every service

| Layer | Mechanism | Purpose |
|-------|-----------|---------|
| HTTP Request | `idempotencyKey` in request → `IdempotencyRecord` table | Duplicate requests return cached response |
| Saga Steps | Unique keys like `${bookingId}-payment` | Payment service deduplicates |
| Kafka Events | Status check before processing | If CONFIRMED, ignore duplicate PAYMENT_SUCCESS |
| Refunds | `${bookingId}-refund-compensation` | Only one refund per booking |
| Webhooks | Status check in handlers | Razorpay may send same event 2-3 times |

### Pattern 6: Dead Letter Queue (DLQ)

**Where:** `booking-service/src/kafka/consumer/booking.consumer.js`

**Problem:** If a Kafka consumer throws an exception, the message is lost or blocks the queue.

**Solution:** `withDLQ` wrapper catches exceptions and forwards failed messages to a DLQ topic (`DLQ_BOOKING`) for later investigation. The consumer continues processing the next message.

### Pattern 7: Leader Election for Background Jobs

**Where:** `booking-service/src/utils/bookingExpiry.js` (Redis-based), `inventory-service/src/utils/lockExpiry.js` (PostgreSQL advisory locks)

**Problem:** Running 3 replicas of booking-service. The expiry job shouldn't run 3 times simultaneously.

**Solution:**
- **Booking service:** Redis `SET expiry-job-lock NX EX 25` — only one wins
- **Inventory service:** PostgreSQL `pg_try_advisory_lock(800001)` — only one wins

Both are non-blocking: losers skip this cycle and try again next interval.

### Pattern 8: Aggregate Recounting (vs. Arithmetic)

**Where:** `inventory-service/src/services/inventory.service.js` — `recountScheduleAggregates()`

**Problem:** If you do `available -= 1` and the transaction fails after the decrement but before commit, the counter drifts.

**Solution:** Always recount from actual rows:
```sql
UPDATE ScheduleInventory SET
  available = (SELECT COUNT(*) FROM SeatInventory WHERE status='AVAILABLE' AND scheduleId=?),
  locked = (SELECT COUNT(*) FROM SeatInventory WHERE status='LOCKED' AND scheduleId=?),
  booked = (SELECT COUNT(*) FROM SeatInventory WHERE status='BOOKED' AND scheduleId=?)
WHERE scheduleId = ?
```

---

## Summary: Complete Request Timeline

```
T+0ms     User clicks "Confirm and Pay"
T+5ms     Frontend generates idempotencyKey, sends POST /bookings
T+10ms    Booking service validates input
T+15ms    Booking service checks idempotency (not duplicate)
T+50ms    Booking service queries inventory availability (HTTP)
T+60ms    Booking service acquires Redis distributed locks (Lua script)
T+65ms    Booking creates DB record: status=PENDING
T+100ms   Saga Step 1: holdSeats() → inventory locks seats (HTTP + DB transaction)
T+105ms   Booking: PENDING → SEATS_HELD
T+200ms   Saga Step 2: createPayment() → payment creates Razorpay order (HTTP + Razorpay API)
T+210ms   Booking: SEATS_HELD → PAYMENT_PENDING
T+250ms   Response returned to frontend with paymentOrder details
T+300ms   Frontend loads Razorpay SDK, opens checkout modal
T+30s     User enters card details, submits
T+35s     Razorpay processes payment → TWO parallel notifications:
            Path A: Frontend callback → /verify-payment → signature check → CAPTURED
            Path B: Razorpay webhook → /webhooks/razorpay → signature check → CAPTURED
T+35.5s   Payment service publishes PAYMENT_SUCCESS to Kafka (whichever path arrived first)
T+36s     Booking consumer receives PAYMENT_SUCCESS
T+36.1s   CAS: PAYMENT_PENDING → CONFIRMING
T+36.2s   Saga Step 3: confirmSeats() → inventory confirms (LOCKED → BOOKED)
T+36.3s   CAS: CONFIRMING → CONFIRMED
T+36.4s   Redis locks force-released
T+36.5s   Publish BOOKING_CONFIRMED to Kafka
T+37s     Frontend polls → sees CONFIRMED → shows success to user
```

---

## Files Reference (Critical Files to Read)

| File | Lines | What to Study |
|------|-------|--------------|
| `booking-service/src/services/booking.service.js` | ~750 | The ENTIRE booking lifecycle |
| `booking-service/src/services/saga.service.js` | ~200 | Saga orchestration + compensation |
| `booking-service/src/utils/distributedLock.js` | ~170 | Redis Lua locking scripts |
| `booking-service/src/utils/bookingExpiry.js` | ~100 | Background expiry job |
| `booking-service/src/kafka/consumer/booking.consumer.js` | ~60 | Event consumption |
| `payment-service/src/services/payment.service.js` | ~460 | Full payment lifecycle |
| `payment-service/src/services/gateways/razorpay.gateway.js` | ~100 | Razorpay integration |
| `payment-service/src/controllers/webhook.controller.js` | ~40 | Webhook handling |
| `inventory-service/src/services/inventory.service.js` | ~470 | All inventory operations |
| `inventory-service/src/utils/lockExpiry.js` | ~130 | Lock cleanup job |
| `frontend/src/components/booking/PaymentButton.jsx` | ~80 | Frontend booking + Razorpay |
| `frontend/src/store/booking.store.js` | ~50 | State management |
| `frontend/src/components/seats/SeatTile.jsx` | ~40 | Seat availability rendering |











This is **one of the most important patterns in distributed systems**

---

# 🔥 What Problem Are We Solving?

You have a booking:

```js
booking = {
  id: "b1",
  status: "PENDING",
  version: 3
}
```

Now multiple processes might try to update it:

### ⚠️ Possible concurrent actors:

1. Payment service → confirms booking
2. Expiry job → cancels booking after timeout
3. User → manually cancels

👉 These can run **at the same time**

---

# ❌ Without CAS (Problem)

Imagine this flow:

### Thread A (Payment success)

* Reads booking (version = 3)
* Updates → `CONFIRMING`

### Thread B (Expiry job)

* Reads booking (version = 3)
* Updates → `CANCELLED`

👉 Now **last write wins**, and your system becomes inconsistent:

* Payment succeeded ❌
* Booking cancelled ❌

💀 This is called a **race condition**

---

# ✅ Solution: CAS (Compare-And-Swap)

You wrote:

```js
const result = await prisma.booking.updateMany({
  where: { id: booking.id, version: booking.version },
  data: { status: 'CONFIRMING', version: { increment: 1 } }
});
```

---

# 🧠 Core Idea

👉 “Update ONLY IF nothing has changed since I last read it”

This is **optimistic locking**

---

# 🔍 Step-by-Step Execution

## Step 1: Read booking

```js
booking.version = 3
```

---

## Step 2: Try to update

```sql
UPDATE booking
SET status = 'CONFIRMING', version = version + 1
WHERE id = 'b1' AND version = 3;
```

---

## Step 3: Two possibilities

---

## ✅ Case 1: No one changed it

* DB row still has `version = 3`
* Condition matches ✅
* Update happens
* Version becomes `4`

```js
result.count === 1
```

👉 SUCCESS

---

## ❌ Case 2: Someone already changed it

Suppose expiry job ran first:

```js
status = CANCELLED
version = 4
```

Now your query becomes:

```sql
WHERE id = 'b1' AND version = 3 ❌
```

👉 No match → **0 rows updated**

```js
result.count === 0
```

👉 FAILURE (stale data)

---

# 🚨 This Line is CRITICAL

```js
if (result.count === 0) throw new StaleStateError();
```

👉 Meaning:

> “My view of the world is outdated. I should NOT proceed.”

---

# ⚡ Why This Is Powerful

## 1. No Locks Needed 🔓

* No DB locking
* No blocking threads
* High performance

---

## 2. Prevents Lost Updates

Without CAS:

```
A writes → overwritten by B ❌
```

With CAS:

```
A writes → B fails → retries ✅
```

---

## 3. Works Perfectly in Microservices

In your system:

* booking-service
* payment-service
* expiry workers

👉 All can safely coordinate using this pattern

---

# 🧩 Why `updateMany` Instead of `update`?

Because:

* `update()` → throws error if not found
* `updateMany()` → returns count

👉 You need:

```js
result.count === 0
```

To detect conflict cleanly

---

# 🧠 Mental Model

Think like this:

> “I will update this row ONLY IF it still looks exactly like I last saw it.”

---

# 📊 Timeline Visualization

```
Time →
------------------------------------------------

T1: Payment reads version = 3
T2: Expiry reads version = 3

T3: Expiry updates → version = 4 (CANCELLED)

T4: Payment tries update WHERE version = 3 ❌
    → fails safely

------------------------------------------------
```

👉 No corruption. No inconsistency.

---

# 🔁 What Happens After Failure?

You typically:

### Option 1: Retry

```js
retry()
```

### Option 2: Re-fetch and decide

```js
const latest = await getBooking()
if (latest.status === 'CANCELLED') abort
```

---

# 🧠 Why Called "Optimistic"?

Because:

> You **assume conflicts are rare**, and only handle them when they happen.

Instead of pessimistic locking:

* ❌ Lock row first
* ❌ Block others

---

# ⚠️ Important Edge Cases (Production Thinking)

### 1. Infinite retries

You must limit retries

---

### 2. Idempotency

Payment success may come twice → must handle

---

### 3. Version overflow

Use bigint if needed (rare but real at scale)

---

### 4. Multi-step workflows

CAS works per-step, not across multiple rows

---

# 🧠 Real-World Systems Using This

* Payment systems (Stripe-like flows)
* Ticket booking (IRCTC-style)
* Inventory systems (your case 👀)
* Distributed job schedulers

---

# 🔥 Your Use Case (VERY IMPORTANT)

In your train booking system:

👉 This ensures:

* Two users cannot confirm same seat
* Expiry job cannot override successful payment
* Cancel request cannot corrupt confirmed booking

---

# 🚀 Final Summary

CAS ensures:

✅ No race conditions
✅ No inconsistent states
✅ Safe concurrent updates
✅ High scalability (no locks)






🔹 1. Why this parsing logic is needed
const payload = typeof rawBody === 'string'
  ? JSON.parse(rawBody)
  : JSON.parse(rawBody.toString('utf8'));
👉 Why?
Webhook data (rawBody) can come in two formats depending on your backend setup:

Case 1: String
rawBody = '{"event":"payment.captured", ... }'
Case 2: Buffer (very common in Node.js)
rawBody = <Buffer 7b 22 65 76 65 6e 74 ... >
👉 Buffers must be converted to string first:

rawBody.toString('utf8')
So this line ensures:

✅ Works for both string & buffer

✅ Prevents JSON parsing errors

🔹 2. What does rawBody actually look like?
This is what Razorpay sends to your webhook 👇

📦 Raw Webhook Body (Actual Example)
{
  "entity": "event",
  "account_id": "acc_ABC123",
  "event": "payment.captured",
  "contains": ["payment"],
  "payload": {
    "payment": {
      "entity": {
        "id": "pay_29QQoUBi66xm2f",
        "entity": "payment",
        "amount": 50000,
        "currency": "INR",
        "status": "captured",
        "order_id": "order_9A33XWu170gUtm",
        "method": "card",
        "captured": true,
        "description": "Test transaction",
        "email": "test@example.com",
        "contact": "9999999999",
        "created_at": 1670000000
      }
    }
  },
  "created_at": 1670000000
}
🔹 3. What happens after parsing?
After:

const payload = JSON.parse(...)
👉 Now payload becomes a JavaScript object

🔹 4. How we get payload.event
const event = payload.event;
From the JSON:

"event": "payment.captured"
👉 So:

event = "payment.captured"
🔹 5. How we get paymentEntity
const paymentEntity = payload.payload?.payment?.entity;
Breaking it:

payload.payload → inner object

.payment → payment wrapper

.entity → actual payment data

👉 Result:

paymentEntity = {
  id: "pay_29QQoUBi66xm2f",
  amount: 50000,
  status: "captured",
  order_id: "order_9A33XWu170gUtm",
  ...
}
🔹 6. Why this check is important
if (!paymentEntity) {
  logger.warn('Webhook payload missing payment entity', { event });
  return { status: 'ignored', event };
}
👉 Why?
Because not all Razorpay webhooks contain payment data

Examples:

order.paid

refund.processed

payment.failed (structure may vary)

👉 So this prevents:

❌ crashes (cannot read property 'entity')

❌ wrong processing

🔹 7. Before vs After Parsing
🧱 Before (rawBody)
"{\"event\":\"payment.captured\",\"payload\":{...}}"
OR

<Buffer 7b 22 65 76 65 6e 74 ... >
🧠 After (payload object)
{
  event: "payment.captured",
  payload: {
    payment: {
      entity: {
        id: "pay_XXX",
        status: "captured"
      }
    }
  }
}
🔹 8. Important Note (VERY CRITICAL ⚠️)
👉 You should always:

Verify webhook signature FIRST

THEN parse JSON

Because:

Signature is based on raw body

If you parse first → signature may fail ❌

🔹 9. Full Flow (Simple)
Razorpay sends webhook → rawBody

You verify signature using raw body

Convert rawBody → JSON (payload)

Extract:

event

paymentEntity

Process accordingly

🧠 Simple Analogy
rawBody = sealed parcel 📦

JSON.parse = opening the parcel

payload.event = label on the item

paymentEntity = actual product inside