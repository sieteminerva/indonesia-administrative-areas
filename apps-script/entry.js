/* Apps Script web app entry points. */
let __addressService = null;

function getAddressService() {
  if (!__addressService) __addressService = AddressService.fromScriptProperties();
  return __addressService;
}

function _getNameById(idKey = "propinsi_id", valueId = 12) {
  try {
    return getAddressService().getNameById(idKey, valueId);
  } catch (error) {
    console.error(`[entry] ID lookup failed for ${idKey}:${valueId}:`, error);
    return null;
  }
}

function _geocodeAddress(kodepos, kelurahan, kecamatan, kota, propinsi) {
  try {
    return getAddressService().geocoder.resolve({ kodepos, kelurahan, kecamatan, kota, propinsi });
  } catch (error) {
    console.error("[entry] Geocoding failed:", error);
    return null;
  }
}

function doGet(e) {
  try {
    return getAddressService().handle(e);
  } catch (error) {
    console.error("[entry] Address service unavailable:", error);
    const payload = { statusCode: 500, success: false, message: `Server error: ${error.message}` };
    return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
  }
}

function doPost(_e) {
  const payload = {
    statusCode: 405,
    success: false,
    message: "Method Not Allowed. The address API is read-only.",
  };
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}
