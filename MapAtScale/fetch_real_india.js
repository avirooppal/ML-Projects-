import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_FILE = path.join(__dirname, 'data', 'restaurants.json');

// Bounding boxes for major Indian cities [minLat, minLng, maxLat, maxLng]
// Made them fairly tight around the city centers to avoid hitting Overpass limits
const CITIES = {
  Mumbai: [18.9, 72.8, 19.1, 72.95],
  Delhi: [28.5, 77.1, 28.7, 77.3],
  Bangalore: [12.85, 77.5, 13.05, 77.7],
  Hyderabad: [17.3, 78.3, 17.5, 78.5],
  Chennai: [12.9, 80.1, 13.1, 80.3],
  Kolkata: [22.4, 88.2, 22.7, 88.4],
  Pune: [18.4, 73.7, 18.6, 73.9]
};

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchCity(name, bbox) {
  const [minLat, minLng, maxLat, maxLng] = bbox;
  const query = `
    [out:json][timeout:25];
    (
      node["amenity"="restaurant"](${minLat}, ${minLng}, ${maxLat}, ${maxLng});
      node["amenity"="cafe"](${minLat}, ${minLng}, ${maxLat}, ${maxLng});
      node["amenity"="fast_food"](${minLat}, ${minLng}, ${maxLat}, ${maxLng});
    );
    out body;
  `;

  const url = 'https://overpass-api.de/api/interpreter';
  
  console.log(`Fetching ${name}...`);
  const res = await fetch(url, {
    method: 'POST',
    body: 'data=' + encodeURIComponent(query),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'MapAtScale-Indian-Data-Fetcher/1.0 (test@example.com)'
    }
  });

  const text = await res.text();
  if (text.startsWith('<')) {
    console.error(`HTML error for ${name}:`, text.substring(0, 100));
    return [];
  }

  const data = JSON.parse(text);
  console.log(` -> Found ${data.elements.length} places in ${name}`);
  return data.elements;
}

function transformNode(node) {
  const tags = node.tags || {};
  // Prefer English name, fallback to standard name, fallback to "Unknown Restaurant"
  let name = tags['name:en'] || tags.name || tags.brand || 'Local Eatery';
  
  return {
    id: `osm_${node.id}`,
    name: name,
    cuisine: tags.cuisine || 'Mixed / Unknown',
    rating: parseFloat((Math.random() * 2 + 3).toFixed(1)), // Mock 3.0 - 5.0
    lat: node.lat,
    lng: node.lon,
    open_now: Math.random() > 0.3, // Mock live data
    eta_minutes: Math.floor(Math.random() * 45) + 15 // Mock live data
  };
}

async function main() {
  const allRestaurants = [];

  for (const [city, bbox] of Object.entries(CITIES)) {
    try {
      const elements = await fetchCity(city, bbox);
      for (const el of elements) {
        if (el.lat && el.lon) {
          allRestaurants.push(transformNode(el));
        }
      }
    } catch (e) {
      console.error(`Failed to fetch ${city}:`, e.message);
    }
    // Sleep to respect rate limits
    await sleep(2500);
  }

  console.log(`\nTotal real restaurants collected: ${allRestaurants.length}`);
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(allRestaurants, null, 2));
  console.log(`Saved to ${OUTPUT_FILE}`);
}

main();
