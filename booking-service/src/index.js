require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const logger = require('./config/logger');
const { config } = require('./config');
const { corsMiddleware } = require('./middlewares/cors.middleware');
const errorHandler = require('./middlewares/error.middleware');
const { reqLogger } = require('./middlewares/req.middleware');
const { disconnectAll } = require('./config/kafka');
const { RedisClient } = require('./config/redis');

const prisma = require('./config/prisma');
const bookingRoutes = require('./routes/booking.route');
const bookingConsumer = require('./kafka/consumer/booking.consumer');
const { startBookingExpiryJob, stopBookingExpiryJob } = require('./utils/bookingExpiry');
const outbox = require('./utils/outbox');

const app = express();

app.use(corsMiddleware);
app.use(helmet({
    crossOriginOpenerPolicy: false,
    crossOriginEmbedderPolicy: false
}));
app.use(reqLogger);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.get('/', (req, res) => {
    res.send('Hello from booking-service');
});

app.get('/health', async (req, res) => {
    let dbHealthy = false;
    try {
        await prisma.$queryRaw`SELECT 1`;
        dbHealthy = true;
    } catch (e) {
        logger.error('Health check: DB unreachable', { error: e.message });
    }

    const redisHealthy = RedisClient.isReady();
    const healthy = dbHealthy && redisHealthy;

    res.status(healthy ? 200 : 503).json({
        success: healthy,
        message: healthy ? 'Booking Service is healthy' : 'Booking Service is degraded',
        redis: redisHealthy,
        database: dbHealthy,
        timestamp: new Date().toISOString(),
    });
});

app.use(bookingRoutes);

app.use(errorHandler);

const startServer = async () => {
    try {
        await bookingConsumer.start();
        startBookingExpiryJob();
        outbox.startRelay();

        const server = app.listen(config.PORT, () => {
            logger.info(`${config.SERVICE_NAME} is running on http://localhost:${config.PORT}`);
        });

        const shutdown = async () => {
            logger.info('Shutting down gracefully...');
            stopBookingExpiryJob();
            outbox.stopRelay();

            server.close(async () => {
                await disconnectAll();
                await RedisClient.closeConnection();
                logger.info('Server closed');
                process.exit(0);
            });
        };

        process.on('SIGTERM', shutdown);
        process.on('SIGINT', shutdown);
    } catch (error) {
        logger.error('Failed to start server', error);
        process.exit(1);
    }
};

startServer();

module.exports = app;
