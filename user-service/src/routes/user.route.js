const express = require('express');
const router = express.Router();

const { requireAuth } = require('../middlewares/auth.middleware');
const { internalAuth } = require('../middlewares/internalAuth.middleware');
const { getprofile, getUserById } = require('../controllers/user.controller');

router.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok', message: 'User route is active' });
});

router.get('/internal/:userId', internalAuth, getUserById);
router.get('/profile', requireAuth, getprofile);

module.exports = router;
