import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

// 在 workerd 内运行实际 fetch 和 FormData，只在请求出站后由本机接管，绝不访问真实服务。
test("Workers 运行时能读两张照片、发送单次编辑、存图，且不会跟随任一上游的跳转", async t => {
  const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url)));
  const root = join(import.meta.dirname, "../src");
  const hits = [];
  let redirectHost;
  const script = `
    import { generateFitting } from "./fitting-image.js";
    import { storePhoto } from "./photos.js";
    export default { async fetch(request, env) {
      try {
        const result = await generateFitting(env, "outfit/a.jpg", "outfit/b.jpg");
        await storePhoto(env, result);
        return new Response("ok");
      } catch (e) {
        return new Response(e.message, {status: 502});
      }
    } };
  `;
  const mf = new Miniflare(convertV4MiniflareOptions({
    name: "fitting-test", compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    modulesRoot: root,
    modules: [
      { type: "ESModule", path: join(root, "test-entry.js"), contents: script },
      ...["fitting-image.js", "photos.js", "http.js"].map(file => ({ type: "ESModule", path: join(root, file) })),
    ],
    bindings: { TRYON_IMAGE_KEY: "fixture", COS_REGION: "local", COS_BUCKET: "test",
      COS_SECRET_ID: "test", COS_SECRET_KEY: "test" },
    outboundService: async req => {
      const { hostname, pathname } = new URL(req.url);
      hits.push([hostname, req.method]);
      if (hostname === redirectHost) return Response.redirect("https://elsewhere.invalid/", 307);
      if (hostname === "test.cos.local.myqcloud.com") {
        if (req.method === "PUT") {
          assert.ok(pathname.endsWith(".png"));
          assert.equal(req.headers.get("Content-Type"), "image/png");
          assert.ok((await req.arrayBuffer()).byteLength > 50);
          return new Response(null);
        }
        return new Response(new Uint8Array([255, 216, 255, pathname.endsWith("a.jpg") ? 1 : 2]));
      }
      assert.equal(hostname, "relay.tuqingyu.xyz");
      assert.equal(pathname, "/v1/images/edits");
      assert.equal(req.headers.get("Authorization"), "Bearer fixture");
      const form = await req.formData();
      assert.equal(form.get("model"), "gpt-image-2");
      const files = form.getAll("image[]");
      assert.deepEqual(await Promise.all(files.map(async f => new Uint8Array(await f.arrayBuffer())[3])), [1, 2]);
      return Response.json({ data: [{ b64_json: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" }] });
    },
  }));
  t.after(() => mf.dispose());
  const run = () => mf.dispatchFetch("https://local/");
  const res = await run();
  assert.equal(res.status, 200, await res.text());
  assert.deepEqual(hits.map(h => h[1]), ["GET", "GET", "POST", "PUT"]);
  for (redirectHost of ["test.cos.local.myqcloud.com", "relay.tuqingyu.xyz"]) {
    hits.length = 0;
    assert.equal((await run()).status, 502);
    assert.ok(hits.every(([host, method]) => host !== "elsewhere.invalid" && method !== "PUT"));
    assert.equal(hits.filter(h => h[1] === "POST").length, redirectHost === "relay.tuqingyu.xyz" ? 1 : 0);
  }
});
