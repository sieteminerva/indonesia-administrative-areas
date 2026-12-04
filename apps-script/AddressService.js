/* AddressService — migrated from rev 1.0 to the Apps Script project root. */
class AddressService {
  constructor(config = {}) {
    if (!config.spreadsheetId && !config.gviz) throw new Error("[AddressService] config.spreadsheetId is required.");
    const defaults = AddressService.defaults();
    this.config = {
      ...defaults,
      ...config,
      levels: { ...defaults.levels, ...(config.levels || {}) },
      detail: { ...defaults.detail, ...(config.detail || {}) },
      cache: { ...defaults.cache, ...(config.cache || {}) },
    };
    this.gviz = config.gviz || new GvizAdapter({ spreadsheetId: this.config.spreadsheetId, cache: this.config.cache });
    this.geocoder = config.geocoder || new Geocoder(this.config.geocoder || {});
  }

  static fromScriptProperties() {
    const properties = PropertiesService.getScriptProperties();
    const spreadsheetId = properties.getProperty("ADDRESS_SHEET_ID");
    const raw = properties.getProperty("ADDRESS_CONFIG");
    let overrides = {};
    if (raw) {
      try {
        overrides = JSON.parse(raw);
      } catch (error) {
        console.warn("[AddressService] ADDRESS_CONFIG is not valid JSON; using defaults.", error);
      }
    }
    return new AddressService({
      ...overrides,
      spreadsheetId: overrides.spreadsheetId || spreadsheetId || AddressService.defaults().spreadsheetId,
    });
  }

  static defaults() {
    return {
      spreadsheetId: "1tPKmIwF75q3-OCMyGzFMUO6VYTpAKWVqCBKng9h3m0s",
      levels: {
        propinsi: {
          sheet: "propinsi",
          id: "propinsi_id",
          name: "propinsi_name",
          parent: null,
          limit: 0,
          orderBy: "propinsi_name",
        },
        kota: { sheet: "kota", id: "kota_id", name: "kota_name", parent: "propinsi_id", limit: 0, orderBy: "kota_name" },
        kecamatan: {
          sheet: "kecamatan",
          id: "kecamatan_id",
          name: "kecamatan_name",
          parent: "kota_id",
          limit: 0,
          orderBy: "kecamatan_name",
        },
        kelurahan: {
          sheet: "kelurahan",
          id: "kelurahan_id",
          name: "kelurahan_name",
          parent: "kecamatan_id",
          limit: 0,
          orderBy: "kelurahan_name",
        },
        kodepos: {
          sheet: "kodepos",
          id: "kodepos_id",
          name: "kodepos_name",
          parent: "kelurahan_id",
          limit: 0,
          orderBy: "kodepos_name",
        },
      },
      detail: {
        sheet: "detail",
        filterColumn: "kodepos_name",
        filterType: "auto",
        columns: [
          "kodepos_name",
          "kodepos_id",
          "kelurahan_id",
          "kelurahan_name",
          "kecamatan_id",
          "kecamatan_name",
          "kota_id",
          "kota_name",
          "propinsi_id",
          "propinsi_name",
        ],
        limit: 1,
        ttlSeconds: 21600,
      },
      geocode: { enabled: true },
      cache: { enabled: true, ttlSeconds: 21600 },
    };
  }

  handle(event) {
    const params = (event && event.parameter) || {};
    const level = String(params.level || "").toLowerCase();
    if (!level) return this._respond().badRequest("Missing required parameter: 'level'.");
    const isSpecial = level === "geocode" || level === "detail" || level === "kodepos_detail";
    const spec = this.config.levels[level];
    if (!isSpecial && !spec) return this._respond().badRequest(`Invalid level parameter: '${level}'.`);
    try {
      if (level === "geocode") {
        const point = this._geocode(params);
        return point
          ? this._respond().ok("Geocoding Success", point)
          : this._respond().notFound("Geocoding failed to find coordinates for the address.");
      }
      if (level === "detail" || level === "kodepos_detail") return this._detail(params);
      return this._respond().ok("Success", this.list(level, params.parentId));
    } catch (error) {
      console.error(`[AddressService] level="${level}" failed:`, error);
      return this._respond().internalError(`Server error: ${error.message}`);
    }
  }

  list(level, parentId) {
    const spec = this.config.levels[level];
    if (!spec) throw new Error(`Invalid level parameter: '${level}'.`);
    const hasParent = parentId !== undefined && parentId !== null && String(parentId) !== "";
    const rows = this.gviz.select({
      sheet: spec.sheet,
      columns: [spec.id, spec.name],
      where: spec.parent && hasParent ? { [spec.parent]: parentId } : undefined,
      whereTypes: spec.parentType ? { [spec.parent]: spec.parentType } : undefined,
      orderBy: spec.orderBy || spec.name,
      limit: spec.limit,
    });
    return rows.map((row) => ({
      [spec.id]: row[spec.id] === undefined ? null : row[spec.id],
      [spec.name]: row[spec.name] === undefined ? null : row[spec.name],
    }));
  }

  getNameById(idKey = "propinsi_id", valueId = 12) {
    if (valueId === undefined || valueId === null || valueId === "") return null;
    const spec = Object.values(this.config.levels).find((level) => level.id === idKey);
    if (!spec) return null;
    try {
      const rows = this.gviz.select({ sheet: spec.sheet, columns: [spec.name], where: { [spec.id]: valueId }, limit: 1 });
      return rows.length ? rows[0][spec.name] : null;
    } catch (error) {
      console.error(`[AddressService] ID lookup failed for ${idKey}:${valueId}:`, error);
      return null;
    }
  }

  _detail(params) {
    const spec = this.config.detail;
    const kodepos = params.kodepos;
    if (!kodepos) return this._respond().badRequest("Missing required parameter: 'kodepos'.");
    const available = this.gviz.columns(spec.sheet);
    const columns = spec.columns.filter((column) => available.indexOf(column) !== -1);
    const rows = this.gviz.select({
      sheet: spec.sheet,
      columns,
      where: { [spec.filterColumn]: kodepos },
      whereTypes: { [spec.filterColumn]: spec.filterType },
      limit: spec.limit || 1,
      ttlSeconds: spec.ttlSeconds,
    });
    if (!rows.length) return this._respond().ok("Success", []);
    let row = rows[0];
    if (String(params.location || "").toLowerCase() === "true") {
      if (this.config.geocode.enabled === false) {
        row = { ...row, latitude: null, longitude: null, geocode_status: "DISABLED" };
      } else {
        const point = this._geocode({
          kodepos: row.kodepos_name || kodepos,
          kelurahan: row.kelurahan_name,
          kecamatan: row.kecamatan_name,
          kota: row.kota_name,
          propinsi: row.propinsi_name,
        });
        row = point
          ? { ...row, ...point, geocode_status: "OK" }
          : { ...row, latitude: null, longitude: null, geocode_status: "NOT_FOUND" };
      }
    }
    return this._respond().ok("Success", [row]);
  }

  _geocode(params) {
    return this.geocoder.resolve({
      kodepos: params.kodepos,
      kelurahan: params.kelurahan,
      kecamatan: params.kecamatan,
      kota: params.kota,
      propinsi: params.propinsi,
    });
  }

  _respond() {
    const create = (statusCode, message, data) => {
      const payload = {
        statusCode,
        success: statusCode >= 200 && statusCode < 300,
        message,
        ...(data === undefined || data === null ? {} : { data }),
      };
      return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
    };
    return {
      ok: (message = "OK", data) => create(200, message, data),
      badRequest: (message = "Bad Request") => create(400, message),
      notFound: (message = "Not Found") => create(404, message),
      internalError: (message = "Internal Server Error") => create(500, message),
      custom: (status, message, data) => create(status, message, data),
    };
  }
}

function serverResponse() {
  const create = (statusCode, message, data) => {
    const payload = {
      statusCode,
      success: statusCode >= 200 && statusCode < 300,
      message,
      ...(data === undefined || data === null ? {} : { data }),
    };
    return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
  };
  return {
    ok: (message = "OK", data) => create(200, message, data),
    badRequest: (message = "Bad Request") => create(400, message),
    unauthorized: (message = "Unauthorized") => create(401, message),
    forbidden: (message = "Forbidden") => create(403, message),
    notFound: (message = "Not Found") => create(404, message),
    internalError: (message = "Internal Server Error") => create(500, message),
    custom: (status, message, data) => create(status, message, data),
  };
}

function _sortData(data, sortBy, order) {
  const sortOrder = order && (order.toLowerCase() === "des" || order.toLowerCase() === "desc") ? -1 : 1;
  return data.sort((a, b) => {
    const aValue = a[sortBy];
    const bValue = b[sortBy];
    if (aValue === null || aValue === undefined) return sortOrder;
    if (bValue === null || bValue === undefined) return -sortOrder;
    if (typeof aValue === "number" && typeof bValue === "number") return (aValue - bValue) * sortOrder;
    if (typeof aValue === "string" && typeof bValue === "string") return aValue.localeCompare(bValue) * sortOrder;
    if (aValue > bValue) return sortOrder;
    if (aValue < bValue) return -sortOrder;
    return 0;
  });
}
