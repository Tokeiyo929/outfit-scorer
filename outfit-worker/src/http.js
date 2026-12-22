const CONFIG = {
  storage: { prefix: "outfit/", signature_expiry: 600, upload_signed_url_expiry: 3600, upload_timeout: 90000 },
  image: { max_upload_bytes: 8 * 1024 * 1024, signed_url_expiry: 604800 },
  records: { max_page_size: 100, default_page_size: 30 },
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const json = (v, status = 200) => new Response(JSON.stringify(v), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS_HEADERS },
});

function pagination(url, maximum = CONFIG.records.max_page_size) {
  const size = Number(url.searchParams.get("limit"));
  const offset = Number(url.searchParams.get("offset"));
  return {
    limit: Number.isSafeInteger(size) && size > 0 ? Math.min(size, maximum) : CONFIG.records.default_page_size,
    offset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
  };
}

export { CONFIG, CORS_HEADERS, json, pagination };
