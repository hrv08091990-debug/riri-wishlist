import assert from 'node:assert/strict';
import test from 'node:test';
import { clearImageUrlCache, rememberSignedImageUrls } from './image-identity.ts';

const now = 1_800_000_000_000;
const url = (file, expiry, signature) => `https://example.supabase.co/storage/v1/object/sign/wishlist-images/${file}?token=x.${Buffer.from(JSON.stringify({ exp: expiry })).toString('base64url')}.${signature}`;
function storage() {
  const values = new Map();
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}
test('authorised reload reuses image URLs without caching item content or booking state', () => {
  const cache = storage();
  const old = url('one.webp', now / 1000 + 900, 'old');
  rememberSignedImageUrls([{ id: 'one', imageUrl: old, title: 'Private title', availability: 'reserved' }], cache, now);
  const fresh = url('one.webp', now / 1000 + 3600, 'new');
  const result = rememberSignedImageUrls([{ id: 'one', imageUrl: fresh, availability: 'available' }], cache, now);
  assert.equal(result[0].imageUrl, old);
  assert.equal(result[0].availability, 'available');
  const serialized = [...cache.values.values()][0];
  assert.equal(serialized.includes('availability'), false);
  assert.equal(serialized.includes('Private title'), false);
});
test('expired, replaced or removed pictures never reuse old signed URLs', () => {
  const cache = storage();
  rememberSignedImageUrls([{ id: 'one', imageUrl: url('one.webp', now / 1000 + 60, 'old') }], cache, now);
  const fresh = url('one.webp', now / 1000 + 3600, 'new');
  assert.equal(rememberSignedImageUrls([{ id: 'one', imageUrl: fresh }], cache, now)[0].imageUrl, fresh);
  const replacement = url('replacement.webp', now / 1000 + 3600, 'new');
  assert.equal(rememberSignedImageUrls([{ id: 'one', imageUrl: replacement }], cache, now)[0].imageUrl, replacement);
  assert.equal(rememberSignedImageUrls([{ id: 'one', imageUrl: null }], cache, now)[0].imageUrl, null);
  assert.equal([...cache.values.values()][0], '[]');
});
test('logout clears the cache and blocked browser storage does not break rendering', () => {
  const cache = storage();
  const input = [{ id: 'one', imageUrl: url('one.webp', now / 1000 + 900, 'old') }];
  rememberSignedImageUrls(input, cache, now);
  clearImageUrlCache(cache);
  assert.equal(cache.values.size, 0);
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); } };
  assert.deepEqual(rememberSignedImageUrls(input, blocked, now), input);
  assert.doesNotThrow(() => clearImageUrlCache(blocked));
});
