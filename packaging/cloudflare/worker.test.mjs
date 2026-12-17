import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "./worker.mjs";

const host = "https://dl.yanmouren.cc";
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("streams the release manifest unchanged through GitHub redirects", async () => {
  const payload = '{"version":"1.5.0"}';
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    if (calls === 1) {
      assert.match(url.href, /releases\/latest\/download\/update-manifest.json$/);
      return new Response(null, { status: 302, headers: { location: "https://release-assets.githubusercontent.com/sample" } });
    }
    return new Response(payload);
  };
  const result = await worker.fetch(new Request(`${host}/latest.json`));
  assert.equal(await result.text(), payload);
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("supports byte ranges and resolves previous blockmaps by filename", async () => {
  globalThis.fetch = async (url, init) => {
    assert.match(url.href, /download\/v1.5.0\/Aperdex.Setup.1.5.0.exe.blockmap$/);
    assert.equal(init.headers.get("range"), "bytes=0-2");
    assert.equal(init.headers.get("cookie"), null);
    return new Response("abc", { status: 206, headers: { "content-range": "bytes 0-2/5" } });
  };
  const result = await worker.fetch(new Request(`${host}/shell/v1.6.0/Aperdex.Setup.1.5.0.exe.blockmap`, { headers: { range: "bytes=0-2", cookie: "private=yes" } }));
  assert.equal(result.status, 206);
  assert.equal(result.headers.get("content-range"), "bytes 0-2/5");
  assert.equal(await result.text(), "abc");
});

test("streams whitelisted mobile model weights from mobile-models releases", async () => {
  globalThis.fetch = async (url) => {
    assert.match(url.href, /download\/mobile-models-v1\/vision_mobile_int8\.onnx$/);
    return new Response("onnx", { status: 200, headers: { "content-length": "4" } });
  };
  const ok = await worker.fetch(new Request(`${host}/mobile-models/v1/vision_mobile_int8.onnx`));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "onnx");
  assert.equal((await worker.fetch(new Request(`${host}/mobile-models/v1/unknown.bin`))).status, 404);
});

test("rejects unknown routes, write methods and external redirects", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: "https://example.org/private" } });
  };
  assert.equal((await worker.fetch(new Request(`${host}/asset/v1.6.0/unrelated.zip`))).status, 404);
  assert.equal((await worker.fetch(new Request(`${host}/latest.json`, { method: "POST" }))).status, 405);
  assert.equal((await worker.fetch(new Request(`${host}/latest.json`))).status, 502);
  assert.equal(calls, 1);
});
