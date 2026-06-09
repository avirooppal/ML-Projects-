import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const style = {
  version: 8,
  sources: {
    'carto-dark': {
      type: 'raster',
      tiles: [
        'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
        'https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
        'https://c.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
        'https://d.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png'
      ],
      tileSize: 256,
      attribution: '&copy; <a href="https://carto.com/">CARTO</a>'
    }
  },
  layers: [
    {
      id: 'carto-dark-layer',
      type: 'raster',
      source: 'carto-dark',
      minzoom: 0,
      maxzoom: 22
    }
  ]
};

const map = new maplibregl.Map({
  container: 'map',
  style: style,
  center: [77.2, 22.0], // Center on India
  zoom: 4.5,
  minZoom: 4,
  maxZoom: 18,
  pitch: 35, // slight tilt for premium feel
  bearing: -10
});

const TILE_SERVER = 'http://localhost:3000';
const tileCache = new Map(); // key -> data

const restaurantsSource = {
  type: 'geojson',
  data: {
    type: 'FeatureCollection',
    features: []
  }
};

map.on('load', () => {
  map.addSource('restaurants', restaurantsSource);

  // Clusters
  map.addLayer({
    id: 'clusters',
    type: 'circle',
    source: 'restaurants',
    filter: ['==', 'type', 'cluster'],
    paint: {
      'circle-radius': [
        'interpolate', ['linear'], ['get', 'count'],
        1, 14,
        10, 20,
        100, 30,
        1000, 45,
        10000, 60
      ],
      'circle-color': [
        'interpolate', ['linear'], ['get', 'count'],
        1, '#feca57',
        100, '#ff9f43',
        1000, '#ee5253',
        10000, '#b33939'
      ],
      'circle-opacity': 0.85,
      'circle-stroke-width': 2,
      'circle-stroke-color': '#fff'
    }
  });

  // Cluster count labels
  map.addLayer({
    id: 'cluster-count',
    type: 'symbol',
    source: 'restaurants',
    filter: ['==', 'type', 'cluster'],
    layout: {
      'text-field': '{count}',
      'text-size': 14
    },
    paint: {
      'text-color': '#ffffff'
    }
  });

  // Individual pins
  map.addLayer({
    id: 'unclustered-point',
    type: 'circle',
    source: 'restaurants',
    filter: ['==', 'type', 'restaurant'],
    paint: {
      'circle-color': '#00d2d3',
      'circle-radius': 6,
      'circle-stroke-width': 2,
      'circle-stroke-color': '#fff'
    }
  });
  
  // Name labels for individual pins
  map.addLayer({
    id: 'unclustered-label',
    type: 'symbol',
    source: 'restaurants',
    filter: ['==', 'type', 'restaurant'],
    layout: {
      'text-field': '{name}',
      'text-size': 12,
      'text-offset': [0, 1.2],
      'text-anchor': 'top'
    },
    paint: {
      'text-color': '#ffffff',
      'text-halo-color': '#000000',
      'text-halo-width': 2
    }
  });

  updateTiles();
});

let updateTimeout;
map.on('moveend', () => {
  clearTimeout(updateTimeout);
  updateTimeout = setTimeout(updateTiles, 80);
});

// Calculate tile coordinate given lon/lat and zoom
function lon2tile(lon, zoom) {
  return (Math.floor((lon + 180) / 360 * Math.pow(2, zoom)));
}
function lat2tile(lat, zoom) {
  return (Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * Math.pow(2, zoom)));
}

async function updateTiles() {
  const z = Math.floor(map.getZoom());
  const bounds = map.getBounds();
  
  const minX = lon2tile(bounds.getWest(), z);
  const maxX = lon2tile(bounds.getEast(), z);
  const minY = lat2tile(bounds.getNorth(), z);
  const maxY = lat2tile(bounds.getSouth(), z);

  const tilesToFetch = [];
  for (let x = minX; x <= Math.min(maxX, minX + 5); x++) {
    for (let y = minY; y <= Math.min(maxY, minY + 5); y++) {
      tilesToFetch.push({ z, x, y });
    }
  }

  // Pre-fetch surrounding bounds (buffer by 1 tile)
  const allTiles = [];
  for (let x = minX - 1; x <= Math.min(maxX + 1, minX + 6); x++) {
    for (let y = minY - 1; y <= Math.min(maxY + 1, minY + 6); y++) {
      allTiles.push({ z, x, y });
    }
  }

  const fetches = allTiles.map(async ({z, x, y}) => {
    const tileKey = `${z}/${x}/${y}`;
    if (!tileCache.has(tileKey)) {
      try {
        const res = await fetch(`${TILE_SERVER}/tiles/${z}/${x}/${y}`);
        if (!res.ok) return;
        const data = await res.json();
        tileCache.set(tileKey, data);
      } catch (e) {
        console.error('Error fetching tile:', tileKey, e);
      }
    }
  });

  await Promise.all(fetches);
  
  // Rebuild features for current zoom
  const currentFeatures = new Map();
  
  // Only use tiles that are in view (not pre-fetched ones) to build the map data,
  // or use all tiles at the current zoom. It's fine to use all cached tiles at current zoom.
  for (const [key, data] of tileCache.entries()) {
    if (data.z === z) {
      data.items.forEach(item => {
        currentFeatures.set(item.id, {
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [item.lng, item.lat]
          },
          properties: item
        });
      });
    }
  }

  const features = Array.from(currentFeatures.values());
  const source = map.getSource('restaurants');
  if (source) {
    source.setData({
      type: 'FeatureCollection',
      features: features
    });
  }
}
