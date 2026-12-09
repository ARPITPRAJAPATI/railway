const ADMIN_BASE_URL = process.env.ADMIN_URL || 'http://localhost:4002';
const HEADERS = {
  'Content-Type': 'application/json',
  'x-user-id': 'seed-admin',
};

const stations = [
  { name: 'New Delhi', code: 'NDLS', city: 'Delhi', state: 'Delhi' },
  { name: 'Kanpur Central', code: 'CNB', city: 'Kanpur', state: 'Uttar Pradesh' },
  { name: 'Prayagraj Junction', code: 'PRYJ', city: 'Prayagraj', state: 'Uttar Pradesh' },
  { name: 'Pt. Deen Dayal Upadhyaya Junction', code: 'DDU', city: 'Mughalsarai', state: 'Uttar Pradesh' },
  { name: 'Howrah Junction', code: 'HWH', city: 'Kolkata', state: 'West Bengal' },
  { name: 'Kota Junction', code: 'KOTA', city: 'Kota', state: 'Rajasthan' },
  { name: 'Vadodara Junction', code: 'BRC', city: 'Vadodara', state: 'Gujarat' },
  { name: 'Mumbai Central', code: 'MMCT', city: 'Mumbai', state: 'Maharashtra' },
  { name: 'Virangana Lakshmibai Jhansi', code: 'JHS', city: 'Jhansi', state: 'Uttar Pradesh' },
  { name: 'Bhopal Junction', code: 'BPL', city: 'Bhopal', state: 'Madhya Pradesh' },
  { name: 'Nagpur Junction', code: 'NGP', city: 'Nagpur', state: 'Maharashtra' },
  { name: 'MGR Chennai Central', code: 'MAS', city: 'Chennai', state: 'Tamil Nadu' },
  { name: 'Pune Junction', code: 'PUNE', city: 'Pune', state: 'Maharashtra' },
  { name: 'KSR Bengaluru City Junction', code: 'SBC', city: 'Bengaluru', state: 'Karnataka' },
  { name: 'Varanasi Junction', code: 'BSB', city: 'Varanasi', state: 'Uttar Pradesh' },
];

const BAY_LAYOUT = [
  'LOWER', 'MIDDLE', 'UPPER',
  'LOWER', 'MIDDLE', 'UPPER',
  'SIDE_LOWER', 'SIDE_UPPER',
];

function generateSeats(basePrice, totalSeats = 72) {
  return Array.from({ length: totalSeats }, (_, i) => {
    const seatType = BAY_LAYOUT[i % 8];
    const priceOffset = seatType === 'LOWER' ? 100 : seatType === 'SIDE_LOWER' ? 50 : 0;
    return {
      seatNumber: i + 1,
      seatType,
      price: basePrice + priceOffset,
    };
  });
}

const trains = [
  { trainNumber: '12301', trainName: 'Howrah Rajdhani Express', coachName: 'B1', seats: generateSeats(2300, 72) },
  { trainNumber: '12952', trainName: 'Mumbai Tejas Rajdhani Express', coachName: 'B1', seats: generateSeats(2400, 72) },
  { trainNumber: '12622', trainName: 'Tamil Nadu Express', coachName: 'B2', seats: generateSeats(2000, 72) },
  { trainNumber: '12628', trainName: 'Karnataka Express', coachName: 'B1', seats: generateSeats(2100, 72) },
  { trainNumber: '22436', trainName: 'New Delhi - Varanasi Vande Bharat Express', coachName: 'C1', seats: generateSeats(1700, 72) },
];

const routes = [
  {
    trainNumber: '12301',
    stations: [
      { stationCode: 'NDLS', sequenceNumber: 1, arrivalTime: null, departureTime: '16:50', distanceFromOrigin: 0 },
      { stationCode: 'CNB', sequenceNumber: 2, arrivalTime: '21:30', departureTime: '21:35', distanceFromOrigin: 440 },
      { stationCode: 'PRYJ', sequenceNumber: 3, arrivalTime: '23:43', departureTime: '23:45', distanceFromOrigin: 635 },
      { stationCode: 'DDU', sequenceNumber: 4, arrivalTime: '01:35', departureTime: '01:45', distanceFromOrigin: 788 },
      { stationCode: 'HWH', sequenceNumber: 5, arrivalTime: '10:05', departureTime: null, distanceFromOrigin: 1447 },
    ],
  },
  {
    trainNumber: '12952',
    stations: [
      { stationCode: 'NDLS', sequenceNumber: 1, arrivalTime: null, departureTime: '16:55', distanceFromOrigin: 0 },
      { stationCode: 'KOTA', sequenceNumber: 2, arrivalTime: '21:35', departureTime: '21:45', distanceFromOrigin: 465 },
      { stationCode: 'BRC', sequenceNumber: 3, arrivalTime: '03:40', departureTime: '03:50', distanceFromOrigin: 992 },
      { stationCode: 'MMCT', sequenceNumber: 4, arrivalTime: '08:35', departureTime: null, distanceFromOrigin: 1384 },
    ],
  },
  {
    trainNumber: '12622',
    stations: [
      { stationCode: 'NDLS', sequenceNumber: 1, arrivalTime: null, departureTime: '21:05', distanceFromOrigin: 0 },
      { stationCode: 'JHS', sequenceNumber: 2, arrivalTime: '02:35', departureTime: '02:43', distanceFromOrigin: 403 },
      { stationCode: 'BPL', sequenceNumber: 3, arrivalTime: '06:45', departureTime: '06:55', distanceFromOrigin: 701 },
      { stationCode: 'NGP', sequenceNumber: 4, arrivalTime: '12:55', departureTime: '13:00', distanceFromOrigin: 1091 },
      { stationCode: 'MAS', sequenceNumber: 5, arrivalTime: '06:35', departureTime: null, distanceFromOrigin: 2182 },
    ],
  },
  {
    trainNumber: '12628',
    stations: [
      { stationCode: 'NDLS', sequenceNumber: 1, arrivalTime: null, departureTime: '20:20', distanceFromOrigin: 0 },
      { stationCode: 'JHS', sequenceNumber: 2, arrivalTime: '02:20', departureTime: '02:28', distanceFromOrigin: 403 },
      { stationCode: 'BPL', sequenceNumber: 3, arrivalTime: '06:30', departureTime: '06:40', distanceFromOrigin: 701 },
      { stationCode: 'PUNE', sequenceNumber: 4, arrivalTime: '19:55', departureTime: '20:00', distanceFromOrigin: 1599 },
      { stationCode: 'SBC', sequenceNumber: 5, arrivalTime: '12:00', departureTime: null, distanceFromOrigin: 2406 },
    ],
  },
  {
    trainNumber: '22436',
    stations: [
      { stationCode: 'NDLS', sequenceNumber: 1, arrivalTime: null, departureTime: '06:00', distanceFromOrigin: 0 },
      { stationCode: 'CNB', sequenceNumber: 2, arrivalTime: '10:08', departureTime: '10:10', distanceFromOrigin: 440 },
      { stationCode: 'PRYJ', sequenceNumber: 3, arrivalTime: '12:08', departureTime: '12:10', distanceFromOrigin: 635 },
      { stationCode: 'BSB', sequenceNumber: 4, arrivalTime: '14:00', departureTime: null, distanceFromOrigin: 759 },
    ],
  },
];

const schedules = [
  { trainNumber: '12301', departureDate: '2026-12-15' },
  { trainNumber: '12301', departureDate: '2026-12-16' },
  { trainNumber: '12301', departureDate: '2026-12-17' },

  { trainNumber: '12952', departureDate: '2026-12-15' },
  { trainNumber: '12952', departureDate: '2026-12-16' },
  { trainNumber: '12952', departureDate: '2026-12-17' },

  { trainNumber: '12622', departureDate: '2026-12-15' },
  { trainNumber: '12622', departureDate: '2026-12-16' },
  { trainNumber: '12622', departureDate: '2026-12-17' },

  { trainNumber: '12628', departureDate: '2026-12-15' },
  { trainNumber: '12628', departureDate: '2026-12-16' },
  { trainNumber: '12628', departureDate: '2026-12-17' },

  { trainNumber: '22436', departureDate: '2026-12-15' },
  { trainNumber: '22436', departureDate: '2026-12-16' },
  { trainNumber: '22436', departureDate: '2026-12-17' },
];

async function request(method, path, body) {
  const res = await fetch(`${ADMIN_BASE_URL}${path}`, {
    method,
    headers: HEADERS,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, json };
}

async function seed() {
  console.log('1) Seeding Stations...');
  const stationMap = new Map();
  const existingStationsRes = await request('GET', '/stations/station');
  const existingStations = existingStationsRes.json?.data || existingStationsRes.json?.stations || [];
  for (const s of existingStations) {
    stationMap.set(s.code, s.id);
  }

  let createdStations = 0;
  for (const s of stations) {
    if (stationMap.has(s.code)) continue;
    const res = await request('POST', '/stations/station', s);
    if (res.ok && res.json?.data?.id) {
      stationMap.set(s.code, res.json.data.id);
      createdStations++;
    } else if (res.status === 409) {
      // Refresh list if conflict
      const refreshed = await request('GET', '/stations/station');
      for (const item of refreshed.json?.data || []) {
        stationMap.set(item.code, item.id);
      }
    } else {
      throw new Error(`Failed creating station ${s.code}: ${res.status} ${JSON.stringify(res.json)}`);
    }
  }
  console.log(`   Stations ready: ${stationMap.size} total (${createdStations} newly created)`);

  console.log('2) Seeding Trains + 72 Seats each...');
  const trainMap = new Map();
  const existingTrainsRes = await request('GET', '/trains/train');
  const existingTrains = existingTrainsRes.json?.data || existingTrainsRes.json?.trains || [];
  for (const t of existingTrains) {
    trainMap.set(t.trainNumber, t.id);
  }

  let createdTrains = 0;
  for (const t of trains) {
    if (trainMap.has(t.trainNumber)) continue;
    const res = await request('POST', '/trains/train', t);
    if (res.ok && res.json?.data?.id) {
      trainMap.set(t.trainNumber, res.json.data.id);
      createdTrains++;
    } else {
      throw new Error(`Failed creating train ${t.trainNumber}: ${res.status} ${JSON.stringify(res.json)}`);
    }
  }
  console.log(`   Trains ready: ${trainMap.size} total (${createdTrains} newly created)`);

  console.log('3) Seeding Routes...');
  let createdRoutes = 0;
  for (const r of routes) {
    const trainId = trainMap.get(r.trainNumber);
    if (!trainId) throw new Error(`Train not found in map: ${r.trainNumber}`);

    const payload = {
      trainId,
      stations: r.stations.map((st) => {
        const stationId = stationMap.get(st.stationCode);
        if (!stationId) throw new Error(`Station not found in map: ${st.stationCode}`);
        return {
          stationId,
          sequenceNumber: st.sequenceNumber,
          arrivalTime: st.arrivalTime,
          departureTime: st.departureTime,
          distanceFromOrigin: st.distanceFromOrigin,
        };
      }),
    };

    const res = await request('POST', '/trains/route', payload);
    if (res.ok) {
      createdRoutes++;
    } else if (res.status === 409) {
      // Route already exists
    } else {
      throw new Error(`Failed creating route for ${r.trainNumber}: ${res.status} ${JSON.stringify(res.json)}`);
    }
  }
  console.log(`   Routes ready: ${createdRoutes} newly created`);

  console.log('4) Seeding Schedules...');
  let createdSchedules = 0;
  for (const sc of schedules) {
    const trainId = trainMap.get(sc.trainNumber);
    if (!trainId) throw new Error(`Train not found in map: ${sc.trainNumber}`);
    const res = await request('POST', '/schedules/schedule', {
      trainId,
      departureDate: sc.departureDate,
    });
    if (res.ok) {
      createdSchedules++;
    } else if (res.status === 409) {
      // Schedule already exists
    } else {
      throw new Error(`Failed creating schedule ${sc.trainNumber} ${sc.departureDate}: ${res.status} ${JSON.stringify(res.json)}`);
    }
  }
  console.log(`   Schedules ready: ${createdSchedules} newly created`);
  console.log('SEEDING COMPLETE!');
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
