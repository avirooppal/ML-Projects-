# Map at Scale: A Plan for Fast, Correct Restaurant Pins

> *"The map should feel like the city — dense where the city is dense, sparse where it's sparse, and always honest about what's there."*

---

## What's Actually Broken

Before designing a solution, it's worth being precise about the failure modes:

| Symptom | Root Cause |
|---|---|
| Pins lag when panning | Fetching raw restaurant rows on every viewport change; re-rendering hundreds of DOM nodes |
| Wrong pins at zoom-out | No spatial aggregation; distant restaurants bleed in, nearby ones get clipped by a naive bounding-box query with a hard row limit |
| Missing pins | `LIMIT 200` plus no spatial index means the DB returns arbitrary rows, not the *nearest* ones |
| Dense city = messy map | No clustering; 1,400 pins in Manhattan renders as visual noise, not information |
| Zoom-in jitter | Cluster positions jump because they're recomputed client-side from scratch on every render pass |

The shared root: **the system treats the map as a search box** (give me restaurants near lat/lng) rather than a **spatial rendering surface** (give me the right visual representation of this viewport at this zoom).

---

## The Mental Model: A Zoom Pyramid

Think of the map like a printed newspaper. A national edition shows only major cities. A city edition shows neighborhoods. A street edition shows every café. Each level shows a *different resolution of the same truth*.

We need to build exactly that pyramid — not on demand, but **pre-computed and cached**.

```
Zoom  2–5  : Continental blobs      → 1 cluster per country
Zoom  6–9  : City-level clusters    → 1 cluster per neighborhood  
Zoom 10–13 : Block-level clusters   → 5–20 restaurants per pin
Zoom 14–17 : Individual restaurants → 1 pin = 1 restaurant
Zoom 18+   : Street view            → expanded card-style markers
```

The key invariant: **a restaurant appears at exactly one place at any zoom level**. It's either inside a cluster or shown individually. Never both, never missing.

---

## Architecture

```
┌────────────────────────────────────────────────────────────┐
│  CLIENT                                                     │
│                                                             │
│  MapView (WebGL canvas, not DOM pins)                       │
│    │                                                        │
│    ├── TileCache (LRU, 500 tiles)                           │
│    │     └── keyed by "{z}/{x}/{y}"                        │
│    │                                                        │
│    └── ViewportTracker                                      │
│          ├── debounce pan/zoom events (80ms)                │
│          └── emit only STABLE viewport changes             │
└───────────────────┬────────────────────────────────────────┘
                    │  HTTP/2  (tile requests, multiplexed)
┌───────────────────▼────────────────────────────────────────┐
│  TILE API  (stateless, horizontally scalable)               │
│                                                             │
│  GET /tiles/{z}/{x}/{y}                                     │
│    → checks Redis cluster cache                             │
│    → on miss: queries spatial index → cluster → cache       │
│    → returns ClusterTile (protobuf or JSON)                 │
│                                                             │
│  GET /restaurants/{id}                                      │
│    → detail card data (name, rating, ETA, cuisine)          │
└───────────────────┬────────────────────────────────────────┘
                    │
┌───────────────────▼────────────────────────────────────────┐
│  SPATIAL INDEX                                              │
│                                                             │
│  Primary:  PostgreSQL + PostGIS                             │
│    CREATE INDEX ON restaurants USING GIST (location);       │
│                                                             │
│  Hot-path: In-process R-tree (rbush / flatbush in Node)    │
│    ├── loaded from DB at startup                            │
│    ├── updated via change stream (CDC or polling)           │
│    └── fits ~5M points in ~200MB RAM                       │
│                                                             │
│  Clustering: Geohash aggregation per zoom level             │
│    Pre-computed nightly, stored in Redis sorted sets        │
└────────────────────────────────────────────────────────────┘
```

---

## The Tile Protocol

Borrow the idea from raster map tiles but carry **data, not pixels**.

A tile is identified by `(z, x, y)` — the standard Web Mercator tile coordinate. Given a viewport, the client computes which tiles it overlaps (a solved problem in every mapping library), then requests those tiles in parallel.

```
GET /tiles/14/9413/6122
→ {
    "z": 14, "x": 9413, "y": 6122,
    "generated_at": 1746220800,
    "items": [
      { "type": "cluster", "lat": 40.7128, "lng": -74.0060, "count": 47, "id": "c_14_9413_6122_0" },
      { "type": "restaurant", "lat": 40.7135, "lng": -74.0071, "id": "r_8821", "name": "Katz's Deli", "rating": 4.8 }
    ]
  }
```

**Why tiles instead of viewport bounding-box queries?**

- **Cacheability**: `GET /tiles/14/9413/6122` is the same request for every user looking at the same block. A bounding-box query (`?lat1=40.71&lng1=-74.01&lat2=...`) is unique per pixel of scroll. Tile cache hit rates are 80–95% vs near-0% for raw bbox queries.
- **Determinism**: A tile always contains the same restaurants (until the data changes). No flicker, no jitter.
- **Prefetching**: When the user is at tile (14, 9413, 6122), we can prefetch the 8 surrounding tiles speculatively.

---

## Clustering Algorithm

### The Problem With Client-Side Clustering

Libraries like **supercluster** (Mapbox's open-source tool) do client-side clustering well — but they require the client to download *all points* in a region first. Fine for 500 restaurants. Terrible for Manhattan at zoom 10 (20,000+ restaurants in view).

### The Plan: Backend Geohash Clustering With a Stable ID

For each zoom level, assign every restaurant a **geohash cell** of appropriate precision:

| Zoom | Geohash precision | Cell size |
|---|---|---|
| 4 | 2 chars | ~1250 km × 625 km |
| 8 | 4 chars | ~39 km × 20 km |
| 12 | 6 chars | ~1.2 km × 0.6 km |
| 14+ | individual | — |

A cluster's **position** is the centroid of its members. Its **ID** is deterministic: `cluster:{geohash}`. This means:

1. The cluster at zoom 12 over the East Village is always `cluster:dr5ruj`. It doesn't jump when a new restaurant opens.
2. When a user zooms in, the cluster smoothly expands into sub-clusters or individuals. We can animate this because we know both the parent and child IDs before the transition completes.

### Incremental Recomputation

Clusters are **not** recomputed from scratch when a restaurant opens or closes. Instead:

```
on restaurant_added(r):
  for zoom in [4, 6, 8, 10, 12]:
    cell = geohash(r.lat, r.lng, precision=zoom_to_precision[zoom])
    redis.hincrby(f"cluster:{cell}", "count", 1)
    redis.hset(f"cluster:{cell}", "centroid", recompute_centroid(...))
  invalidate_tile_cache_for(r.lat, r.lng, all_zooms)
```

A restaurant open/close invalidates O(log N) tiles, not the whole cache.

---

## Frontend Rendering: Canvas, Not DOM

Rendering 500 `<div>` elements as map pins is the main source of pan lag. Each pin is a DOM node with styles, event listeners, and layout. Panning = repositioning 500 nodes.

**Use a canvas (or WebGL) renderer instead.**

- **Option A — Leaflet + Canvas layer**: Drop-in, no WebGL required. Use `L.Canvas` renderer. Pins become canvas draw calls. 10× faster than DOM at 500+ markers.
- **Option B — deck.gl ScatterplotLayer**: WebGL-based, handles millions of points at 60fps. Best for large cities.
- **Option C — MapLibre GL JS**: Treats restaurant pins as a GeoJSON source layer. Native WebGL, cluster support built in.

**Recommendation: MapLibre GL JS** — it speaks the same tile coordinates as the backend, has first-class cluster rendering, and handles zoom transitions gracefully.

```javascript
map.addSource('restaurants', {
  type: 'geojson',
  data: '/api/viewport-geojson',   // or assembled from tile fetches
  cluster: false,                  // WE cluster server-side; client just renders
});

map.addLayer({
  id: 'clusters',
  type: 'circle',
  source: 'restaurants',
  filter: ['==', 'type', 'cluster'],
  paint: {
    'circle-radius': ['interpolate', ['linear'], ['get', 'count'],
      1, 14,   10, 20,   100, 30,   1000, 50
    ],
    'circle-color': '#FF4F00',
  }
});
```

---

## Request Flow: Step by Step

```
User pans to new position
  │
  ▼
ViewportTracker fires (after 80ms debounce — suppresses intermediate states)
  │
  ▼
Compute visible tile IDs at current zoom level
  │
  ├─► For tiles already in TileCache → render immediately (zero latency)
  │
  └─► For missing tiles → batch request to /tiles/{z}/{x}/{y}
          │
          ▼
       API receives requests (HTTP/2, up to 6 parallel)
          │
          ├─► Redis hit → return cached ClusterTile (<1ms)
          │
          └─► Redis miss →
                  query R-tree for points in tile bbox
                  → group by geohash cell
                  → compute centroids + counts
                  → write to Redis (TTL: 5 min for zoom<14, 60s for zoom≥14)
                  → return ClusterTile
          │
          ▼
       Client receives tiles → merge into GeoJSON source → MapLibre re-renders
       (only the diff — not a full repaint)
```

**Perceived latency target**: < 100ms for cached tiles, < 300ms for uncached.

---

## Prefetching: Anticipating the User

Panning is predictable. When the user is moving east, they'll probably keep moving east.

```javascript
// On each stable viewport event, request the 8 surrounding tiles too
const prefetchNeighbors = (z, x, y) => {
  const neighbors = [
    [z, x-1, y-1], [z, x, y-1], [z, x+1, y-1],
    [z, x-1, y  ],               [z, x+1, y  ],
    [z, x-1, y+1], [z, x, y+1], [z, x+1, y+1],
  ];
  neighbors
    .filter(([z,x,y]) => !tileCache.has(`${z}/${x}/${y}`))
    .forEach(([z,x,y]) => tileCache.prefetch(z, x, y));
};
```

This hides latency: by the time the user pans into the next tile, it's already in cache.

---

## Data Model

```sql
-- restaurants table
CREATE TABLE restaurants (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL,
  cuisine     TEXT,
  rating      NUMERIC(2,1),
  location    GEOGRAPHY(POINT, 4326) NOT NULL,   -- PostGIS geography type
  open_now    BOOLEAN,
  eta_minutes INT,
  created_at  TIMESTAMPTZ DEFAULT now()
);

-- The critical index
CREATE INDEX idx_restaurants_location
  ON restaurants USING GIST (location);

-- Partial index for open restaurants only (common query filter)
CREATE INDEX idx_restaurants_open_location
  ON restaurants USING GIST (location)
  WHERE open_now = TRUE;
```

---

## Test Strategy

### Unit: Cluster Correctness

```python
def test_cluster_covers_all_points():
    """Every restaurant must appear in exactly one cluster at every zoom level."""
    restaurants = generate_random_restaurants(n=10_000, bbox=NYC_BBOX)
    for zoom in range(4, 18):
        clusters = compute_clusters(restaurants, zoom)
        restaurant_ids_in_clusters = {
            r_id
            for cluster in clusters
            for r_id in cluster.member_ids
        }
        assert restaurant_ids_in_clusters == {r.id for r in restaurants}
```

```python
def test_cluster_stable_id():
    """Adding a restaurant doesn't change the ID of existing clusters."""
    base = generate_random_restaurants(n=1000, bbox=NYC_BBOX)
    clusters_before = {c.id: c for c in compute_clusters(base, zoom=12)}
    
    extra = generate_random_restaurants(n=1, bbox=CORNER_OF_NYC)
    clusters_after = {c.id: c for c in compute_clusters(base + extra, zoom=12)}
    
    for cluster_id, cluster in clusters_before.items():
        if cluster_id in clusters_after:  # it wasn't split
            assert clusters_after[cluster_id].id == cluster_id
```

### Integration: Tile Completeness

```python
def test_tile_query_is_exhaustive():
    """All restaurants inside a tile's bounding box must appear in the response."""
    z, x, y = 14, 9413, 6122
    bbox = tile_to_bbox(z, x, y)
    
    ground_truth = db.query(
        "SELECT id FROM restaurants WHERE ST_Within(location, ST_MakeEnvelope(...))"
    )
    tile_response = client.get(f"/tiles/{z}/{x}/{y}").json()
    
    # At zoom 14, no clustering — every restaurant should be individually listed
    tile_ids = {item['id'] for item in tile_response['items']}
    assert tile_ids == {r['id'] for r in ground_truth}
```

### Performance: Load Test

```bash
# Simulate 1000 concurrent users panning around Manhattan
# Each user requests ~9 tiles (3×3 viewport grid) per pan event
# Target: p95 < 200ms, p99 < 500ms

k6 run --vus 1000 --duration 60s manhattan_pan_test.js
```

```javascript
// manhattan_pan_test.js
import http from 'k6/http';
import { sleep } from 'k6';

const NYC_TILES = precompute_tiles_for_bbox(NYC_BBOX, zoom=14); // ~8000 tiles

export default () => {
  const tile = randomChoice(NYC_TILES);
  const responses = http.batch(
    surroundingTiles(tile).map(([z,x,y]) => ['GET', `/tiles/${z}/${x}/${y}`])
  );
  responses.forEach(r => check(r, { 'status 200': r => r.status === 200 }));
  sleep(2); // simulates user pausing before next pan
};
```

### Visual Regression

Take screenshots of the map at 10 canonical viewports (Times Square at zoom 14, all of NYC at zoom 10, etc.) and diff them on each deploy. Catches rendering regressions that don't show up in unit tests.

---

## Why Not Just Use Existing Solutions?

| Approach | Why We Don't Just Use It |
|---|---|
| **Google Maps clustering** | Black box; can't control cluster stability or cache behavior; tied to Google's pricing |
| **Supercluster (client-side)** | Requires downloading all points in viewport first; breaks at 5000+ points |
| **Raw PostGIS bbox query** | Not cacheable; different result per pixel of pan; no clustering |
| **ElasticSearch geo_distance** | Good spatial queries, but no tile protocol, no cluster stability guarantees |
| **Vector tile servers (Martin, pg_tileserv)** | These serve *geometry* tiles, not application-layer cluster tiles; we'd still need to build the clustering layer |

Our approach isn't novel — it's close to how Google Maps, Yelp, and Foursquare actually work internally. The insight is that **a tile server architecture applied to point clusters** solves caching, correctness, and performance simultaneously. Most teams reach for client-side clustering first and pay the cost later.

---

## What I'd Build First (MVP Order)

1. **Seed script** — generate 50,000 synthetic restaurants across 5 cities with realistic density distributions (Zipf-distributed across neighborhoods).

2. **Tile API endpoint** — single Node.js file, in-memory flatbush R-tree, geohash clustering, no cache yet. Proves correctness before adding complexity.

3. **Correctness tests** — the two cluster tests above. These are the north star.

4. **Redis cache layer** — add after tests pass. Measure before/after latency.

5. **Frontend** — MapLibre GL JS, tile fetching, prefetch neighbors. No fancy UI, just correct pins.

6. **Load test** — k6 against the full stack. Tune TTLs and R-tree update strategy based on results.

7. **Zoom transition animations** — cluster expand/collapse with smooth interpolation. This is polish, not correctness, so it comes last.

---

## The One Thing

If I had to summarize the entire plan in a single principle:

> **Treat the map as a tile server, not a search API. Cluster on the backend, cache by tile coordinate, render on canvas. Everything else is details.**

The map gets fast when requests are cacheable. It gets correct when every restaurant appears in exactly one place at every zoom level. It gets smooth when rendering happens off the DOM. These three things — cacheability, correctness invariant, canvas rendering — are the actual fixes. Everything above is how to implement them.
