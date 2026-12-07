const { consumer, producer, connectProducer } = require('../../config/kafka');
const emailService = require('../../services/email.service');
const logger = require('../../config/logger');
const { KAFKA_TOPICS } = require('../../constants/topics');
const { withDLQ } = require('../../../shared/utils/dlqHandler');

class EmailConsumer {
    async start() {
        try {
            await consumer.connect();
            await connectProducer();
            logger.info('Email consumer connected to Kafka broker');

            const topics = [
                KAFKA_TOPICS.OTP_EMAIL,
                KAFKA_TOPICS.WELCOME_EMAIL,
                KAFKA_TOPICS.BOOKING_CONFIRMED,
                KAFKA_TOPICS.BOOKING_CANCELLED,
                KAFKA_TOPICS.BOOKING_FAILED,
            ];
            await consumer.subscribe({
                topics,
                fromBeginning: false,
            });

            logger.info(`Subscribed to Kafka topics: ${topics.join(', ')}`);

            await consumer.run({
                eachMessage: withDLQ(producer, KAFKA_TOPICS.DLQ_NOTIFICATION, logger, async ({ topic, partition, parsedValue }) => {
                    logger.info(`Received event from topic [${topic}] (partition ${partition})`);
                    await this.handleMessage(topic, parsedValue);
                }),
            });

            logger.info('Email consumer is actively listening for notification events...');
        } catch (error) {
            logger.error('Failed to start email consumer:', error.message);
            throw error;
        }
    }

    async handleMessage(topic, data) {
        switch (topic) {
            case KAFKA_TOPICS.OTP_EMAIL:
                await this.handleOtpEmail(data);
                break;

            case KAFKA_TOPICS.WELCOME_EMAIL:
                await this.handleWelcomeEmail(data);
                break;

            case KAFKA_TOPICS.BOOKING_CONFIRMED:
                await this.handleBookingConfirmed(data);
                break;

            case KAFKA_TOPICS.BOOKING_CANCELLED:
                await this.handleBookingCancelled(data);
                break;

            case KAFKA_TOPICS.BOOKING_FAILED:
                await this.handleBookingFailed(data);
                break;

            default:
                logger.warn(`Unknown Kafka topic received: ${topic}`);
        }
    }

    async handleOtpEmail(data) {
        const { email, otp, ttlMinutes } = data;
        if (!email || !otp) {
            logger.warn('Skipping OTP email: missing email or otp payload', data);
            return;
        }
        await emailService.sendOtpEmail(email, otp, ttlMinutes || 5);
    }

    async handleWelcomeEmail(data) {
        const { email, firstName } = data;
        if (!email) {
            logger.warn('Skipping welcome email: missing email payload', data);
            return;
        }
        await emailService.sendWelcomeEmail(email, firstName || 'User');
    }

    async handleBookingConfirmed(data) {
        if (!data?.email || !data?.bookingId) {
            logger.warn('Skipping booking confirmed email: missing email or bookingId', { bookingId: data?.bookingId });
            return;
        }
        await emailService.sendBookingConfirmedEmail(data);
    }

    async handleBookingCancelled(data) {
        if (!data?.email || !data?.bookingId) {
            logger.warn('Skipping booking cancelled email: missing email or bookingId', { bookingId: data?.bookingId });
            return;
        }
        await emailService.sendBookingCancelledEmail(data);
    }

    async handleBookingFailed(data) {
        if (!data?.email || !data?.bookingId) {
            logger.warn('Skipping booking failed email: missing email or bookingId', { bookingId: data?.bookingId });
            return;
        }
        await emailService.sendBookingFailedEmail(data);
    }

    async stop() {
        try {
            await consumer.disconnect();
            logger.info('Email consumer disconnected');
        } catch (err) {
            logger.error('Error stopping consumer:', err.message);
        }
    }
}

module.exports = new EmailConsumer();
