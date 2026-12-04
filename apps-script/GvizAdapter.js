class GvizAdapter {
  constructor(options = {}) {
    if (!options.spreadsheetId) throw new Error("[GvizAdapter] options.spreadsheetId is required.");
    this.spreadsheetId = options.spreadsheetId;
    this.token = options.token || null;
    this.headers = options.headers || {};
    this.logger = options.logger || console;
    this.cache = {
      enabled: true,
      ttlSeconds: 21600,
      prefix: "gviz",
      maxBytes: 95000,
      ...(options.cache || {}),
    };
    this.limits = { default: 0, ...(options.limits || {}) };
  }

  query(sheet, tq, options = {}) {
    const query = String(tq || "").trim();
    if (!query) throw new Error("[GvizAdapter] Empty query.");
    const ttl = options.ttlSeconds === undefined ? this.cache.ttlSeconds : options.ttlSeconds;
    const cacheKey = this._cacheKey(sheet, query);
    const cache = ttl > 0 && this.cache.enabled ? this._scriptCache() : null;
    if (cache) {
      const hit = cache.get(cacheKey);
      if (hit) {
        try {
          return JSON.parse(hit);
        } catch (error) {
          this.logger.warn("[GvizAdapter] Dropping unreadable cache entry.", error);
        }
      }
    }
    const result = this._fetch(sheet, query);
    if (cache) {
      const serialized = JSON.stringify(result);
      if (serialized.length <= this.cache.maxBytes) cache.put(cacheKey, serialized, ttl);
    }
    return result;
  }

  rows(sheet, tq, options = {}) {
    return this.query(sheet, tq, options).records;
  }

  select(spec = {}) {
    const sheet = spec.sheet;
    if (!sheet) throw new Error("[GvizAdapter] select() requires a sheet.");
    const headerTitles = this.columns(sheet);
    const columnExpr =
      spec.columns && spec.columns.length
        ? spec.columns.map((name) => this._columnExpression(sheet, name, headerTitles)).join(", ")
        : "*";
    let tq = `select ${columnExpr}`;
    const where = this._whereClause(sheet, spec.where, headerTitles, spec.whereTypes);
    if (where) tq += ` where ${where}`;
    if (spec.orderBy) {
      const column = typeof spec.orderBy === "string" ? spec.orderBy : spec.orderBy.column;
      const direction =
        typeof spec.orderBy === "string"
          ? "asc"
          : String(spec.orderBy.direction || "asc").toLowerCase() === "desc"
            ? "desc"
            : "asc";
      tq += ` order by ${this._columnExpression(sheet, column, headerTitles)} ${direction}`;
    }
    const limit = spec.limit === undefined ? this.limits.default : Number(spec.limit) || 0;
    if (limit > 0) tq += ` limit ${limit}`;
    if (spec.offset) tq += ` offset ${Number(spec.offset)}`;
    const result = this.query(sheet, tq, { ttlSeconds: spec.ttlSeconds });
    if (spec.columns && spec.columns.length) {
      return result.rows.map((cells) => {
        const record = {};
        spec.columns.forEach((name, index) => {
          record[name] = cells[index] === undefined ? null : cells[index];
        });
        return record;
      });
    }
    return result.records;
  }

  columns(sheet) {
    if (Array.isArray(this.headers[sheet]) && this.headers[sheet].length) return this.headers[sheet];
    const probe = this.query(sheet, "select * limit 1");
    this.headers[sheet] = probe.cols.slice();
    return this.headers[sheet];
  }

  clearCache(sheet) {
    const cache = this._scriptCache();
    if (!cache) return;
    cache.put(`${this.cache.prefix}:stamp:${sheet}`, String(Date.now()), this.cache.ttlSeconds);
  }

  _fetch(sheet, tq) {
    const url = `https://docs.google.com/spreadsheets/d/${this.spreadsheetId}/gviz/tq?sheet=${encodeURIComponent(sheet)}&tq=${encodeURIComponent(tq)}&tqx=out:json`;
    const response = UrlFetchApp.fetch(url, {
      headers: { Authorization: `Bearer ${this._oauthToken()}` },
      muteHttpExceptions: true,
    });
    const text = response.getContentText() || "";
    const code = response.getResponseCode();
    if (code !== 200) throw new Error(`[GvizAdapter] GViz returned HTTP ${code} for sheet "${sheet}".`);
    if (!/^\s*(\/\*O_o\*\/)?\s*\{/.test(text) && text.indexOf("setResponse(") === -1) {
      throw new Error(
        `[GvizAdapter] Sheet "${sheet}" did not return JSON. Check the spreadsheet id, sheet name, and that the script can read the file.`,
      );
    }
    let payload = text;
    if (payload.indexOf("setResponse(") !== -1) {
      payload = payload.replace(/[\s\S]*setResponse\(/, "").replace(/\);?\s*$/, "");
    } else {
      payload = payload.replace("/*O_o*/", "").trim();
    }
    let json;
    try {
      json = JSON.parse(payload);
    } catch (error) {
      throw new Error(`[GvizAdapter] Invalid JSON from sheet "${sheet}": ${error.message}`);
    }
    if (json.status && json.status !== "ok") {
      const details = (json.errors || []).map((item) => item.detailed_message || item.message).join("; ");
      throw new Error(`[GvizAdapter] Query failed on "${sheet}": ${details || json.status}`);
    }
    const table = json.table || {};
    const cols = (table.cols || []).map((col, index) => col.label || col.id || `COL_${index}`);
    const rows = (table.rows || []).map((row) => (row && row.c ? row.c.map((cell) => (cell ? cell.v : null)) : []));
    return {
      cols,
      rows,
      records: rows.map((cells) => {
        const record = {};
        cols.forEach((col, index) => {
          record[col] = cells[index] === undefined ? null : cells[index];
        });
        return record;
      }),
    };
  }

  _whereClause(sheet, where, headerTitles, types = {}) {
    if (!where) return "";
    return Object.keys(where)
      .filter((key) => where[key] !== undefined && where[key] !== null && where[key] !== "")
      .map((key) => `${this._columnExpression(sheet, key, headerTitles)} = ${GvizAdapter.literal(where[key], types[key])}`)
      .join(" and ");
  }

  _columnExpression(sheet, name, headerTitles) {
    const index = headerTitles.indexOf(name);
    if (index >= 0) return GvizAdapter.columnLetter(index);
    throw new Error(
      `[GvizAdapter] Column "${name}" not found in sheet "${sheet}". Available: ${headerTitles.join(", ") || "(none)"}.`,
    );
  }

  static literal(value, type = "auto") {
    const text = String(value);
    if (type === "string") return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
    if (type === "number") return text === "" ? "0" : String(Number(text));
    if (text === "") return "''";
    if (/^-?\d+(\.\d+)?$/.test(text)) return text;
    return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  }

  static columnLetter(index) {
    let letters = "";
    let current = Number(index) + 1;
    while (current > 0) {
      const remainder = (current - 1) % 26;
      letters = String.fromCharCode(65 + remainder) + letters;
      current = Math.floor((current - 1) / 26);
    }
    return letters;
  }

  _cacheKey(sheet, query) {
    const cache = this._scriptCache();
    const stamp = cache ? cache.get(`${this.cache.prefix}:stamp:${sheet}`) || "0" : "0";
    return `${this.cache.prefix}:${this.spreadsheetId}:${sheet}:${stamp}:${this._hash(query)}`;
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

  _oauthToken() {
    if (this.token) return this.token;
    try {
      return ScriptApp.getOAuthToken();
    } catch (error) {
      throw new Error(
        "[GvizAdapter] No OAuth token available. Run as a user with spreadsheet read access, or pass token explicitly.",
      );
    }
  }
}
