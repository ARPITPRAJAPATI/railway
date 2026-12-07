require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const logger = require('./src/config/logger');
const { config } = require('./src/config');
const { disconnectProducer } = require('./src/config/kafka');

// Routes
const stationRoutes = require('./src/routes/station.route');
const trainRoutes = require('./src/routes/train.route');
const scheduleRoutes = require('./src/routes/schedule.route');

// Middlewares
const { corsMiddleware } = require('./src/middlewares/cors.middleware');
const errorHandler = require('./src/middlewares/error.middleware');
const { reqLogger } = require('./src/middlewares/req.middleware');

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
    res.send('Hello from index.js of admin-service');
});

app.get('/health', (req, res) => {
    res.status(200).json({
        success: true,
        message: 'Admin Service is healthy',
        timestamp: new Date().toISOString()
    });
});

// API Routes
app.use('/stations', stationRoutes);
app.use('/station', stationRoutes);
app.use('/trains', trainRoutes);
app.use('/schedules', scheduleRoutes);

// Error handler (must be last)
app.use(errorHandler);

const startServer = async () => {
    try {
        const server = app.listen(config.PORT, () => {
            logger.info(`${config.SERVICE_NAME} running on http://localhost:${config.PORT}`);
        });

        const shutdown = async () => {
            logger.info('Shutting down gracefully...');
            server.close(async () => {
                await disconnectProducer();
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
