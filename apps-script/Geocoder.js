class Geocoder {
  constructor(options = {}) {
    this.enabled = options.enabled !== false;
    this.region = options.region || "id";
    this.minAddressLength = options.minAddressLength || 10;
    this.cacheTtlSeconds = options.cacheTtlSeconds || 2592000;
    this.logger = options.logger || console;
  }

  resolve(parts = {}) {
    if (!this.enabled) return null;
    const address = this._compose(parts);
    if (address.length < this.minAddressLength) return null;
    const cacheKey = `geo:${this._hash(address)}`;
    const cache = this._scriptCache();
    if (cache) {
      const hit = cache.get(cacheKey);
      if (hit) return hit === "null" ? null : JSON.parse(hit);
    }
    const result = this._lookup(address);
    if (cache) cache.put(cacheKey, JSON.stringify(result), this.cacheTtlSeconds);
    return result;
  }

  _compose(parts) {
    return [parts.kodepos, parts.kelurahan, parts.kecamatan, parts.kota, parts.propinsi, "Indonesia"]
      .filter((part) => part !== null && part !== undefined && String(part).trim() !== "")
      .map((part) => String(part).trim())
      .join(", ");
  }

  _lookup(address) {
    try {
      const response = Maps.newGeocoder().setRegion(this.region).geocode(address);
      if (response.status !== "OK" || !response.results || !response.results.length) return null;
      const best = response.results[0];
      const location = best.geometry && best.geometry.location;
      if (!location) return null;
      return { latitude: location.lat, longitude: location.lng, formatted_address: best.formatted_address };
    } catch (error) {
      this.logger.warn(`[Geocoder] Lookup failed for "${address}": ${error.message}`);
      return null;
    }
  }

  _scriptCache() {
    try {
      return CacheService.getScriptCache();
    } catch (error) {
      return null;
    }
  }

  _hash(text) {
    let hash = 2166136261 >>> 0;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(16);
  }
}
