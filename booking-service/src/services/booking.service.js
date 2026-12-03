const prisma = require('../config/prisma');
const logger = require('../config/logger');
const { config } = require('../config');
const { inventoryClient, extractError: extractInventoryError } = require('./inventoryClient');
const { paymentClient, extractError: extractPaymentError } = require('./paymentClient');
const { userClient } = require('./userClient');
const { stationClient } = require('./stationClient');
const { acquireSeatLocks, releaseSeatLocks, forceReleaseSeatLocks } = require('../utils/distributedLock');
const saga = require('./saga.service');
const outbox = require('../utils/outbox');
const { KAFKA_TOPICS } = require('../../../shared/constants/kafka-topics');
const { BadRequestError, NotFoundError, ConflictError, StaleStateError } = require('../utils/error');

// ─── Create Booking ──────────────────────────────────────────────────────────

// --- SEGMENT BOOKING: Added fromStationId, toStationId, fromSeq, toSeq params ---
const createBooking = async (userId, scheduleId, seatIds, passengers, idempotencyKey, fromStationId, toStationId, fromSeq, toSeq) => {
    // 1. Validate input
    if (!scheduleId || !seatIds || !Array.isArray(seatIds) || seatIds.length === 0) {
        throw new BadRequestError('scheduleId and seatIds (non-empty array) are required');
    }
    if (!passengers || !Array.isArray(passengers) || passengers.length === 0) {
        throw new BadRequestError('passengers (non-empty array) is required');
    }
    if (seatIds.length !== passengers.length) {
        throw new BadRequestError('Number of seats must match number of passengers');
    }
    if (!idempotencyKey) {
        throw new BadRequestError('idempotencyKey is required');
    }

    // --- SEGMENT BOOKING: Validate segment params if provided ---
    if (fromSeq && toSeq && fromSeq >= toSeq) {
        throw new BadRequestError('fromStation must come before toStation in route');
    }

    // 2. Claim the idempotency key BEFORE doing any work. A concurrent duplicate
    //    now loses here — on the unique constraint — instead of racing all the way
    //    through seat holds and payment-order creation alongside us.
    const idempotencyEventKey = `booking:${idempotencyKey}`;
    const claim = await claimIdempotency(idempotencyEventKey);
    if (claim.replay) return claim.replay;

    // From here on every exit path must either complete or release the claim.
    const sortedSeatIds = [...seatIds].sort(); // sorted: deadlock prevention for distributed locks
    let booking;
    let lockValue = null;

    try {
        // 3. Fetch schedule availability and seat details from inventory
        const availability = await inventoryClient.getAvailability(scheduleId);
        if (availability.status !== 'ACTIVE') {
            throw new BadRequestError('Schedule is not active');
        }

        // Prevent booking trains that have already departed
        if (new Date(availability.departureDate) < new Date()) {
            throw new BadRequestError('Cannot book a train that has already departed');
        }

        // --- SEGMENT BOOKING: Pass segment params to get segment-aware seat availability ---
        const seatData = await inventoryClient.getSeats(scheduleId, {
            fromSeq: fromSeq || undefined,
            toSeq: toSeq || undefined,
        });
        const seatMap = new Map(seatData.seats.map(s => [s.seatId, s]));

        // Verify all requested seats exist and are available
        const bookingSeats = [];
        let totalAmount = 0;
        for (const seatId of seatIds) {
            const seat = seatMap.get(seatId);
            if (!seat) {
                throw new NotFoundError(`Seat ${seatId} not found in schedule`);
            }
            // --- SEGMENT BOOKING: Use segmentStatus when available for segment-aware validation ---
            const isAvailable = (fromSeq && toSeq && seat.segmentStatus !== undefined)
                ? seat.segmentStatus === 'AVAILABLE'
                : seat.status === 'AVAILABLE';
            if (!isAvailable) {
                throw new ConflictError(`Seat #${seat.seatNumber} is not available for this segment`, 'SEATS_UNAVAILABLE');
            }
            bookingSeats.push(seat);
            totalAmount += seat.price;
        }

        // 4. Acquire Redis distributed locks (segment-aware keys for segment bookings)
        const lockResult = await acquireSeatLocks(
            scheduleId,
            sortedSeatIds,
            `pre-${Date.now()}`, // temporary ID before booking is created
            config.BOOKING_TTL_SECONDS,
            fromSeq,  // --- SEGMENT BOOKING: include in lock key
            toSeq     // --- SEGMENT BOOKING: include in lock key
        );

        if (!lockResult.acquired) {
            throw new ConflictError(
                'One or more seats are being booked by another user. Please try again.',
                'SEATS_LOCKED'
            );
        }
        lockValue = lockResult.lockValue;

        // 5. Create booking record in DB
        const lockExpiresAt = new Date(Date.now() + config.BOOKING_TTL_SECONDS * 1000);

        booking = await prisma.booking.create({
            data: {
                userId,
                scheduleId,
                trainId: availability.trainId,
                trainNumber: availability.trainNumber,
                trainName: availability.trainName,
                departureDate: new Date(availability.departureDate),
                status: 'PENDING',
                totalAmount,
                seatCount: seatIds.length,
                fromStationId: fromStationId || null,  // --- SEGMENT BOOKING
                toStationId: toStationId || null,      // --- SEGMENT BOOKING
                fromSeq: fromSeq || null,              // --- SEGMENT BOOKING
                toSeq: toSeq || null,                  // --- SEGMENT BOOKING
                idempotencyKey,
                lockExpiresAt,
                seats: {
                    create: bookingSeats.map((seat, index) => ({
                        seatId: seat.seatId,
                        seatNumber: seat.seatNumber,
                        seatType: seat.seatType,
                        price: seat.price,
                    })),
                },
                passengers: {
                    create: passengers.map((p, index) => ({
                        name: p.name,
                        age: p.age,
                        gender: p.gender,
                        seatId: seatIds[index] || null, // use original order to match user's intended seat assignment
                    })),
                },
            },
            include: { seats: true, passengers: true },
        });

        // 6. Execute saga Step 1: Hold seats in inventory
        await saga.executeHoldSeats(booking, sortedSeatIds, config.LOCK_TTL_SECONDS, fromSeq, toSeq); // --- SEGMENT BOOKING

        // 7. Execute saga Step 2: Create payment order
        const paymentOrder = await saga.executeCreatePayment(booking);

        // Refresh booking after updates
        booking = await prisma.booking.findUnique({
            where: { id: booking.id },
            include: { seats: true, passengers: true },
        });

        // 8. Build the response and mark the claim COMPLETED
        const response = {
            bookingId: booking.id,
            status: booking.status,
            totalAmount: booking.totalAmount,
            lockExpiresAt: booking.lockExpiresAt,
            seats: booking.seats.map(s => ({
                seatId: s.seatId,
                seatNumber: s.seatNumber,
                seatType: s.seatType,
                price: s.price,
            })),
            passengers: booking.passengers.map(p => ({
                name: p.name,
                age: p.age,
                gender: p.gender,
            })),
            paymentOrder: {
                paymentOrderId: paymentOrder.paymentOrderId,
                gatewayOrderId: paymentOrder.gatewayOrderId,
                amount: paymentOrder.amount,
                currency: paymentOrder.currency,
                keyId: paymentOrder.keyId,
            },
        };

        await completeIdempotency(idempotencyEventKey, response);

        return response;

    } catch (error) {
        // Compensate on failure
        logger.error(`Booking creation failed for user ${userId}`, { error: error.message });

        // Only roll back saga steps if a booking was actually created — i.e. if real
        // work happened downstream. Failures before that point (schedule inactive,
        // seat unavailable, lock contention) have nothing to compensate, and running
        // compensateAll for them would refund payments that never existed.
        if (booking) {
            await saga.compensateAll(booking, sortedSeatIds);
            await prisma.booking.update({
                where: { id: booking.id },
                data: {
                    status: 'FAILED',
                    failureReason: error.response?.data?.message || error.message,
                },
            });
        }

        // Release Redis locks (segment-aware). No-op when we never acquired them.
        await releaseSeatLocks(scheduleId, sortedSeatIds, lockValue, fromSeq, toSeq);

        // Free the key so the user can legitimately retry with the same idempotencyKey.
        await releaseIdempotency(idempotencyEventKey);

        throw error;
    }
};