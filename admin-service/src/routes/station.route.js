const express = require('express');
const { createStation, updateStation, deleteStation, getAllStations, getStationById } = require('../controllers/station.controller');

const { getUserContext } = require('../middlewares/getUserContext.middleware');
const { internalAuth } = require('../middlewares/internalAuth.middleware');

const router = express.Router();

router.get("/internal/:stationId", internalAuth, getStationById);
router.get("/station", getUserContext, getAllStations);
router.get("/station/:stationId", getUserContext, getStationById);
router.post("/station", getUserContext, createStation);
router.put("/station/:stationId", getUserContext, updateStation);
router.delete("/station/:stationId", getUserContext, deleteStation);

module.exports = router;