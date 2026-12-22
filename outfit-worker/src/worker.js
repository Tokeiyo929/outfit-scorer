import { CORS_HEADERS, json } from "./http.js";
import { listRecords, saveRecord, updateRecord, deleteRecord } from "./records.js";
import { listItems, saveItem, updateItem, deleteItem } from "./items.js";
import { listInspirations, saveInspiration, deleteInspiration } from "./inspirations.js";
import { getStats } from "./stats.js";
import { listTryons, tryonGet, tryonCreate, personGet, personPut } from "./tryons.js";

const collections = {
  records: { list: listRecords, create: saveRecord, update: updateRecord, remove: deleteRecord },
  items: { list: listItems, create: saveItem, update: updateItem, remove: deleteItem },
  inspirations: { list: listInspirations, create: saveInspiration, remove: deleteInspiration },
  tryons: { list: listTryons, create: tryonCreate, get: tryonGet },
};
collections.outfits = collections.records;
collections.garments = collections.items;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const { method } = request;
    if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
    try {
      if (path === "/api/health") return json({ ok: true, ts: Date.now() });
      if (path === "/api/stats" && method === "GET") return await getStats(env);
      if (path === "/api/tryons/person") {
        if (method === "GET") return await personGet(env);
        if (method === "PUT") return await personPut(env, await request.json());
      }
      const match = /^\/api\/([a-z]+)(?:\/([^/]+))?$/.exec(path);
      if (!match || !Object.hasOwn(collections, match[1])) return json({ error: "not found" }, 404);
      const route = collections[match[1]];
      const id = match[2];
      if (id === undefined) {
        if (method === "GET") return await route.list(env, url);
        if (method === "POST") return await route.create(env, await request.json());
      } else {
        if (!/^[1-9]\d{0,17}$/.test(id)) return json({ error: "非法 id" }, 400);
        if (method === "GET" && route.get) return await route.get(env, id);
        if (method === "PUT" && route.update) return await route.update(env, id, await request.json());
        if (method === "DELETE" && route.remove) return await route.remove(env, id);
      }
      return json({ error: "method not allowed" }, 405);
    } catch (error) {
      if (error instanceof SyntaxError) return json({ error: "请求数据格式错误" }, 400);
      console.error("[outfit-worker]", path, error && error.message);
      return json({ error: "服务异常，请稍后重试" }, 500);
    }
  },
};
