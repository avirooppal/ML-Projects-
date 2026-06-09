import fs from 'fs';
import { faker } from '@faker-js/faker';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const NUM_RESTAURANTS = 50000;
const OUTPUT_FILE = path.join(__dirname, 'data', 'restaurants.json');

const BBOX = {
  minLng: -74.25909,
  minLat: 40.477399,
  maxLng: -73.700181,
  maxLat: 40.916178
};

function generateRestaurant(id) {
  return {
    id: `r_${id}`,
    name: faker.company.name() + ' Restaurant',
    cuisine: faker.helpers.arrayElement(['Italian', 'Mexican', 'Chinese', 'Indian', 'American', 'Japanese', 'Thai', 'French', 'Vegan']),
    rating: parseFloat((Math.random() * 2 + 3).toFixed(1)),
    lat: Math.random() * (BBOX.maxLat - BBOX.minLat) + BBOX.minLat,
    lng: Math.random() * (BBOX.maxLng - BBOX.minLng) + BBOX.minLng,
    open_now: Math.random() > 0.3,
    eta_minutes: Math.floor(Math.random() * 45) + 15
  };
}

function main() {
  console.log(`Generating ${NUM_RESTAURANTS} restaurants...`);
  const dataDir = path.join(__dirname, 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir);
  }

  const restaurants = [];
  for (let i = 0; i < NUM_RESTAURANTS; i++) {
    restaurants.push(generateRestaurant(i));
  }

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(restaurants, null, 2));
  console.log(`Saved to ${OUTPUT_FILE}`);
}

main();
