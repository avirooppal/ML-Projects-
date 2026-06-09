import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Flatbush from 'flatbush';
import ngeohash from 'ngeohash';
import * as tilebelt from '@mapbox/tilebelt';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.static('client'));

const DATA_FILE = path.join(__dirname, 'data', 'restaurants.json');
let restaurants = [];
let index;

const ZOOM_TO_PRECISION = {
  0: 1, 1: 1, 2: 2, 3: 2, 4: 2, 5: 3, 6: 3, 7: 4, 8: 4,
  9: 5, 10: 5, 11: 6, 12: 6, 13: 7
};

export function init() {
  console.log('Loading data...');
  if (!fs.existsSync(DATA_FILE)) {
    console.error(`Data file not found: ${DATA_FILE}. Please run seed.js first.`);
    return;
  }
  const data = fs.readFileSync(DATA_FILE, 'utf-8');
  restaurants = JSON.parse(data);

  console.log('Building spatial index...');
  index = new Flatbush(restaurants.length);
  for (const r of restaurants) {
    index.add(r.lng, r.lat, r.lng, r.lat);
  }
  index.finish();
  console.log('Index ready.');
}

app.get('/tiles/:z/:x/:y', (req, res) => {
  if (!index) {
    return res.status(500).json({ error: 'Index not ready' });
  }

  const z = parseInt(req.params.z, 10);
  const x = parseInt(req.params.x, 10);
  const y = parseInt(req.params.y, 10);

  const bbox = tilebelt.tileToBBOX([x, y, z]);
  const [minLng, minLat, maxLng, maxLat] = bbox;

  const foundIndices = index.search(minLng, minLat, maxLng, maxLat);
  const foundRestaurants = foundIndices.map(i => restaurants[i]);

  if (z < 14) {
    const precision = ZOOM_TO_PRECISION[z] || 2;
    const clusters = {};

    for (const r of foundRestaurants) {
      const hash = ngeohash.encode(r.lat, r.lng, precision);
      if (!clusters[hash]) {
        clusters[hash] = { count: 0, latSum: 0, lngSum: 0 };
      }
      clusters[hash].count++;
      clusters[hash].latSum += r.lat;
      clusters[hash].lngSum += r.lng;
    }

    const items = Object.entries(clusters).map(([hash, data]) => ({
      type: 'cluster',
      id: `cluster:${hash}`,
      lat: data.latSum / data.count,
      lng: data.lngSum / data.count,
      count: data.count
    }));

    res.json({ z, x, y, generated_at: Date.now(), items });
  } else {
    const items = foundRestaurants.map(r => ({
      type: 'restaurant',
      id: r.id,
      name: r.name,
      rating: r.rating,
      cuisine: r.cuisine,
      lat: r.lat,
      lng: r.lng,
      open_now: r.open_now,
      eta_minutes: r.eta_minutes
    }));
    res.json({ z, x, y, generated_at: Date.now(), items });
  }
});

app.get('/restaurants/:id', (req, res) => {
  const r = restaurants.find(r => r.id === req.params.id);
  if (r) {
    res.json(r);
  } else {
    res.status(404).json({ error: 'Not found' });
  }
});

const PORT = process.env.PORT || 3000;

import { fileURLToPath as fu2p } from 'url';
const isMain = process.argv[1] === fu2p(import.meta.url);

if (isMain) {
  init();
  app.listen(PORT, () => {
    console.log(`Tile server running on port ${PORT}`);
  });
}

export { app };
