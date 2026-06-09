import test from 'node:test';
import assert from 'node:assert';
import request from 'supertest';
import { app, init } from '../server.js';

test('Map Tile Server', async (t) => {
  init();

  await t.test('should return clusters at lower zoom levels (z=10)', async () => {
    // Zoom 10, NYC area roughly tile x: 301, y: 384
    const res = await request(app).get('/tiles/10/301/384');
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.items);
    
    if (res.body.items.length > 0) {
      assert.strictEqual(res.body.items[0].type, 'cluster');
      assert.match(res.body.items[0].id, /^cluster:/);
      assert.ok(res.body.items[0].count > 0);
    }
  });

  await t.test('should return individual restaurants at high zoom levels (z=14)', async () => {
    // Zoom 14, NYC area roughly tile x: 4824, y: 6157
    const res = await request(app).get('/tiles/14/4824/6157');
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.items);
    
    if (res.body.items.length > 0) {
      assert.strictEqual(res.body.items[0].type, 'restaurant');
      assert.match(res.body.items[0].id, /^r_/);
    }
  });
});
