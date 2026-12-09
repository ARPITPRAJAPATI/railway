const express = require('express');
const { createSchedule, getAllSchedules, cancelSchedule } = require('../controllers/schedule.controller');
const { getUserContext } = require('../middlewares/getUserContext.middleware');

const router = express.Router();

router.post("/schedule", getUserContext, createSchedule);
router.get("/schedule", getUserContext, getAllSchedules);
router.put("/schedule/:scheduleId", getUserContext, cancelSchedule);

module.exports = router;