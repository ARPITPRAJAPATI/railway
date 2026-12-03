const prisma = require('../config/prisma');
const logger = require('../config/logger');
const { config } = require('../config');
const { redis } = require('../config/redis');
const { forceReleaseSeatLocks } = require('./distributedLock');
const { compensateAll } = require('../services/saga.service');
const { userClient } = require('../services/userClient');
const bookingProducer = require('../kafka/producer/booking.producer');

const fetchUserForNotification = async (userId) => {
    try {
        const user = await userClient.getUserById(userId);
        return user ? { email: user.email, firstName: user.firstName } : {};
    } catch (err) {
        logger.warn('Failed to enrich expiry event with user details', {
            userId,
            error: err.message,
        });
        return {};
    }
};

let expiryInterval = null;

const LEADER_KEY = 'booking:expiry-job:leader';
const LEADER_TTL_SECONDS = 25;

async function tryAcquireLeadership() {
    try {
        const result = await redis.set(LEADER_KEY, process.pid.toString(), 'NX', 'EX', LEADER_TTL_SECONDS);
        return result === 'OK';
    } catch (err) {
        logger.error('Failed to acquire expiry job leadership', { error: err.message });
        return false;
    }
}

async function cleanExpiredBookings() {
    const isLeader = await tryAcquireLeadership();
    if (!isLeader) {
        logger.debug('Skipping expiry job — another instance is the leader');
        return;
    }

    try {
        const expiredBookings = await prisma.booking.findMany({
            where: {
                status: { in: ['PENDING', 'SEATS_HELD', 'PAYMENT_PENDING'] },
                lockExpiresAt: { lt: new Date() },
            },
            include: { seats: true },
        });

        if (expiredBookings.length === 0) return;

        logger.info(`Found ${expiredBookings.length} expired booking(s) to clean up`);

        for (const booking of expiredBookings) {
            try {
                const seatIds = booking.seats.map(s => s.seatId).sort();

                const claimed = await prisma.booking.updateMany({
                    where: {
                        id: booking.id,
                        version: booking.version,
                        status: { in: ['PENDING', 'SEATS_HELD', 'PAYMENT_PENDING'] },
                    },
                    data: {
                        status: 'EXPIRED',
                        failureReason: 'booking_timeout',
                        version: { increment: 1 },
                    },
                });

                if (claimed.count === 0) {
                    logger.info(`Booking ${booking.id} already handled by another process, skipping expiry`);
                    continue;
                }

                await compensateAll(booking, seatIds);
                await forceReleaseSeatLocks(booking.scheduleId, seatIds, booking.fromSeq, booking.toSeq);

                try {
                    const userInfo = await fetchUserForNotification(booking.userId);
                    await bookingProducer.publishBookingFailed({
                        bookingId: booking.id,
                        userId: booking.userId,
                        email: userInfo.email,
                        firstName: userInfo.firstName,
                        scheduleId: booking.scheduleId,
                        reason: 'booking_timeout',
                    });
                } catch (err) {
                    logger.error('Failed to publish BOOKING_FAILED for expired booking', {
                        bookingId: booking.id,
                        error: err.message,
                    });
                }

                logger.info(`Expired booking ${booking.id} cleaned up`, {
                    previousStatus: booking.status,
                });
            } catch (error) {
                logger.error(`Failed to clean up expired booking ${booking.id}`, {
                    error: error.message,
                });
            }
        }
    } catch (error) {
        logger.error('Error in booking expiry job', { error: error.message });
    }
}

function startBookingExpiryJob() {
    cleanExpiredBookings();
    expiryInterval = setInterval(cleanExpiredBookings, config.BOOKING_EXPIRY_CHECK_INTERVAL_MS);
    logger.info(`Booking expiry job started (interval: ${config.BOOKING_EXPIRY_CHECK_INTERVAL_MS}ms)`);
}

function stopBookingExpiryJob() {
    if (expiryInterval) {
        clearInterval(expiryInterval);
        expiryInterval = null;
        logger.info('Booking expiry job stopped');
    }
}

module.exports = { startBookingExpiryJob, stopBookingExpiryJob };
