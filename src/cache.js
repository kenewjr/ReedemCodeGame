// Simple In-Memory TTL Cache for High-Frequency Public APIs
const apiCache = new Map();
function getCachedApi(key) {
  const item = apiCache.get(key);
  if (item && item.until > Date.now()) return item.data;
  apiCache.delete(key);
  return null;
}
function setCachedApi(key, data) {
  const now = Date.now();
  for (const [id, entry] of apiCache) {
    if (entry.until > now) break;
    apiCache.delete(id);
  }
  apiCache.delete(key);
  if (apiCache.size >= 64) apiCache.delete(apiCache.keys().next().value);
  apiCache.set(key, { until: now + 10000, data });
}
function clearApiCache() {
  apiCache.clear();
}

export { apiCache, getCachedApi, setCachedApi, clearApiCache };
