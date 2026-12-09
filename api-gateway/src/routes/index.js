const express = require('express');
const { createProxy, getCircuitBreakerStatus } = require('../services/proxy');
const { requireAuth } = require('../middlewares/auth.middleware');
const { ipRateLimit, endpointRateLimit, combinedRateLimit } = require('../middlewares/rateLimiting.middleware');
const { config } = require('../config');

const router = express.Router();

// ─────────────────────────────────────────────────────────────────────────────
//  Service proxies
// ─────────────────────────────────────────────────────────────────────────────

const userServiceProxy = createProxy('userService', config.SERVICES.USER_SERVICE_URL);

// ─────────────────────────────────────────────────────────────────────────────
//  Gateway health
// ─────────────────────────────────────────────────────────────────────────────

router.get('/gateway/health', (req, res) => {
    res.status(200).json({
        success: true,
        service: 'api-gateway',
        status: 'healthy',
        timestamp: new Date().toISOString(),
    });
});

// ─────────────────────────────────────────────────────────────────────────────
//  User Service — Auth routes (PUBLIC)
//  Gateway path            → Downstream path
//  /api/users/auth/*       → /auth/*
// ─────────────────────────────────────────────────────────────────────────────

// Register (step 1 — send OTP)
router.post(
    '/users/auth/send-otp',
    endpointRateLimit(5, 900000),   // 5 attempts / 15 min per IP
    userServiceProxy
);

// Verify OTP + complete registration
router.post(
    '/users/auth/verify-otp',
    endpointRateLimit(10, 900000),
    userServiceProxy
);

// Login
router.post(
    '/users/auth/login',
    endpointRateLimit(10, 900000),
    userServiceProxy
);

// Refresh access token
router.get(
    '/users/auth/refresh',
    endpointRateLimit(20, 900000),
    userServiceProxy
);

router.post(
    '/users/auth/refresh',
    endpointRateLimit(20, 900000),
    userServiceProxy
);

// Google OAuth
router.post(
    '/users/auth/google',
    endpointRateLimit(10, 900000),
    userServiceProxy
);

router.post(
    '/users/auth/google-auth',
    endpointRateLimit(10, 900000),
    userServiceProxy
);

// Logout
router.post(
    '/users/auth/logout',
    requireAuth,
    userServiceProxy
);

// ─────────────────────────────────────────────────────────────────────────────
//  User Service — Protected user routes
//  Gateway path            → Downstream path
//  /api/users/user/*       → /user/*
// ─────────────────────────────────────────────────────────────────────────────

// Get current user profile
router.get(
    '/users/user/profile',
    requireAuth,
    combinedRateLimit,
    userServiceProxy
);

// Update profile (future)
router.put(
    '/users/user/profile',
    requireAuth,
    combinedRateLimit,
    userServiceProxy
);

// ─────────────────────────────────────────────────────────────────────────────
//  Admin Service — Protected admin routes
// ─────────────────────────────────────────────────────────────────────────────
const adminServiceProxy = createProxy('adminService', config.SERVICES.ADMIN_SERVICE_URL);

router.post('/admins/stations/station', requireAuth, combinedRateLimit, adminServiceProxy);
router.get('/admins/stations/station', requireAuth, combinedRateLimit, adminServiceProxy);
router.get('/admins/stations/station/:stationId', requireAuth, combinedRateLimit, adminServiceProxy);
router.put('/admins/stations/station/:stationId', requireAuth, combinedRateLimit, adminServiceProxy);
router.delete('/admins/stations/station/:stationId', requireAuth, combinedRateLimit, adminServiceProxy);
router.post('/admins/trains/train', requireAuth, combinedRateLimit, adminServiceProxy);
router.get('/admins/trains/train', requireAuth, combinedRateLimit, adminServiceProxy);
router.get('/admins/trains/train/:trainId', requireAuth, combinedRateLimit, adminServiceProxy);
router.post('/admins/trains/route', requireAuth, combinedRateLimit, adminServiceProxy);
router.post('/admins/schedules/schedule', requireAuth, combinedRateLimit, adminServiceProxy);
router.get('/admins/schedules/schedule', requireAuth, combinedRateLimit, adminServiceProxy);
router.put('/admins/schedules/schedule/:scheduleId', requireAuth, combinedRateLimit, adminServiceProxy);

// ─────────────────────────────────────────────────────────────────────────────
//  Search Service — Public routes
// ─────────────────────────────────────────────────────────────────────────────
const searchServiceProxy = createProxy('searchService', config.SERVICES.SEARCH_SERVICE_URL);

router.get('/search/trains', endpointRateLimit(60, 60000), searchServiceProxy);
router.get('/search/autocomplete', endpointRateLimit(120, 60000), searchServiceProxy);

// ─────────────────────────────────────────────────────────────────────────────
//  Inventory Service
// ─────────────────────────────────────────────────────────────────────────────
const inventoryServiceProxy = createProxy('inventoryService', config.SERVICES.INVENTORY_SERVICE_URL);

router.get('/inventory/schedules/:scheduleId/availability', endpointRateLimit(120, 60000), inventoryServiceProxy);
router.get('/inventory/schedules/:scheduleId/seats', requireAuth, combinedRateLimit, inventoryServiceProxy);

// ─────────────────────────────────────────────────────────────────────────────
//  Booking Service — Authenticated routes
// ─────────────────────────────────────────────────────────────────────────────
const bookingServiceProxy = createProxy('bookingService', config.SERVICES.BOOKING_SERVICE_URL);

router.post('/bookings/bookings', requireAuth, endpointRateLimit(5, 60000), bookingServiceProxy);
router.get('/bookings/bookings', requireAuth, combinedRateLimit, bookingServiceProxy);
router.get('/bookings/bookings/:bookingId', requireAuth, combinedRateLimit, bookingServiceProxy);
router.post('/bookings/bookings/:bookingId/verify-payment', requireAuth, combinedRateLimit, bookingServiceProxy);
router.post('/bookings/bookings/:bookingId/cancel', requireAuth, combinedRateLimit, bookingServiceProxy);

// ─────────────────────────────────────────────────────────────────────────────
//  Payment Service — Razorpay Webhook (public)
// ─────────────────────────────────────────────────────────────────────────────
const paymentServiceProxy = createProxy('paymentService', config.SERVICES.PAYMENT_SERVICE_URL);

router.post('/payments/webhooks/razorpay', paymentServiceProxy);

router.get('/gateway/circuit-breakers', (req, res) => {
    res.status(200).json({
        success: true,
        circuitBreakers: getCircuitBreakerStatus(),
    });
});

module.exports = router;