import { CONFIG } from "./http.js";

/* ---------------- COS（与 myfood-worker 同一套签名实现） ---------------- */
function cosConfig(env) {
  const { COS_SECRET_ID: secretId, COS_SECRET_KEY: secretKey, COS_BUCKET: bucket, COS_REGION: region } = env;
  if (![secretId, secretKey, bucket, region].every(value => typeof value === "string" && value)) {
    throw new Error("COS configuration missing");
  }
  return { secretId, secretKey, host: `${bucket}.cos.${region}.myqcloud.com` };
}

async function sha1HexStr(data) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(data));
  return hex(new Uint8Array(buf));
}
async function hmacSha1(data, key) {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data));
  return hex(new Uint8Array(sig));
}
function hex(buf) { return [...buf].map(b => b.toString(16).padStart(2, "0")).join(""); }

function cosAuth(method, path, host, secretId, secretKey, expiry, extra = {}) {
  return (async () => {
    const headers = { ...extra, host };
    const names = Object.keys(headers).sort();
    const canonical = names.map(k => k + "=" + encodeURIComponent(headers[k])).join("&");
    const formatStr = `${method}\n${path}\n\n${canonical}\n`;
    const sha1Hex = await sha1HexStr(formatStr);
    const now = Math.floor(Date.now() / 1000) - 60;
    const end = now + expiry;
    const signTime = `${now};${end}`;
    const strToSign = `sha1\n${signTime}\n${sha1Hex}\n`;
    const signKey = await hmacSha1(signTime, secretKey);
    const signature = await hmacSha1(strToSign, signKey);
    return `q-sign-algorithm=sha1&q-ak=${secretId}&q-sign-time=${signTime}&q-key-time=${signTime}&q-header-list=${names.join(";")}&q-url-param-list=&q-signature=${signature}`;
  })();
}

// 对象名只由服务端决定。重试同一份文件复用原路径，签名只允许写入指定长度与校验值的 JPEG。
async function itemPhotoKey(env, requestId, size, md5) {
  const { secretKey } = cosConfig(env);
  const id = await hmacSha1(`garment:${requestId.toLowerCase()}:${size}:${md5}`, secretKey);
  return CONFIG.storage.prefix + "garment-" + id + ".jpg";
}

async function itemUploadTicket(env, key, size, md5) {
  const { secretId, secretKey, host } = cosConfig(env);
  const headers = {
    "content-length": String(size), "content-md5": md5,
    "content-type": "image/jpeg", "x-cos-forbid-overwrite": "true",
  };
  const authorization = await cosAuth("put", "/" + key, host, secretId, secretKey, 360, headers);
  return { upload_url: `https://${host}/${key}`, authorization };
}

async function checkItemPhoto(env, key, size) {
  const url = await cosSignedUrl(env, key);
  const response = await fetch(url, { headers: { Range: "bytes=0-2" }, signal: AbortSignal.timeout(5000) });
  if (response.status >= 500) throw new Error("COS verification failed");
  if (response.status !== 206 || response.headers.get("Content-Range") !== "bytes 0-2/" + size) {
    await response.body?.cancel();
    return false;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

async function cosSignedUrl(env, key) {
  if (!key) return "";
  const { secretId, secretKey, host } = cosConfig(env);
  const q = await cosAuth("get", "/" + key, host, secretId, secretKey, CONFIG.image.signed_url_expiry);
  return `https://${host}/${key}?${q}`;
}

async function cosPut(env, key, body, contentType) {
  const { secretId, secretKey, host } = cosConfig(env);
  const auth = await cosAuth("put", "/" + key, host, secretId, secretKey, CONFIG.storage.upload_signed_url_expiry);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CONFIG.storage.upload_timeout);
  try {
    const response = await fetch(`https://${host}/${encodeURI(key)}`, {
      method: "PUT",
      headers: { Authorization: auth, "Content-Type": contentType },
      body,
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("COS upload failed: " + response.status);
  } catch (e) {
    if (e.name === "AbortError") throw new Error("COS upload timeout");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

// 数据库提交后再清理旧图。COS 故障不能把已完成的操作报告成失败。
async function cosDeleteObject(env, key) {
  if (!key) return false;
  try {
    return await deleteObject(env, key);
  } catch (e) {
    console.warn("COS delete failed");
    return false;
  }
}

async function deleteObject(env, key) {
  if (!key.startsWith(CONFIG.storage.prefix)) return false;
  const { secretId, secretKey, host } = cosConfig(env);
  const auth = await cosAuth("delete", "/" + key, host, secretId, secretKey, CONFIG.storage.signature_expiry);
  const res = await fetch(`https://${host}/${encodeURI(key)}?${auth}`, { method: "DELETE", headers: { "User-Agent": "outfit-worker" } });
  return res.ok;
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

/* 照片数据URL解析：{buf, contentType, ext} / {error} / null（没传） */
function parsePhoto(photo) {
  if (photo == null || photo === "") return null;
  const invalid = { error: "照片格式不正确", status: 400 };
  if (typeof photo !== "string" || !/^data:image\/(jpeg|jpg|png);base64,/i.test(photo)) return invalid;
  const commaIdx = photo.indexOf(",");
  const meta = photo.slice(5, commaIdx).toLowerCase();
  const b64 = photo.slice(commaIdx + 1);
  if (!b64) return invalid;
  if (b64.length > 4 * Math.ceil(CONFIG.image.max_upload_bytes / 3)) return { error: "照片超过 8MB" };
  let buf;
  try {
    const binary = atob(b64);
    if (!binary.length) return invalid;
    buf = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) buf[i] = binary.charCodeAt(i);
  } catch {
    return invalid;
  }
  if (buf.byteLength > CONFIG.image.max_upload_bytes) {
    return { error: `照片太大：${(buf.byteLength / 1024 / 1024).toFixed(1)}MB 上限 8MB` };
  }
  const contentType = meta.includes("png") ? "image/png" : "image/jpeg";
  const ext = contentType === "image/png" ? "png" : "jpg";
  return { buf, contentType, ext };
}
async function storePhoto(env, parsed) {
  // 平铺存储：日期做文件名前缀，不按天建目录（outfit/20261109_1793...-ab3k2x.jpg）
  const key = `${CONFIG.storage.prefix}${todayStamp()}_${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${parsed.ext}`;
  await cosPut(env, key, parsed.buf, parsed.contentType);
  return key;
}

export { cosSignedUrl, cosDeleteObject, parsePhoto, storePhoto, itemPhotoKey, itemUploadTicket, checkItemPhoto };
