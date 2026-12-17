const RELEASES = "https://github.com/Yanmouren-27/aperdex/releases";
const VERSION = String.raw`\d+\.\d+\.\d+`;
const tagged = (tag, name) => `${RELEASES}/download/${tag}/${name}`;
const pinned = new RegExp(`^/shell/(v${VERSION})/latest\\.yml$`);
const overlay = new RegExp(`^/asset/(v${VERSION})/(aperdex-app-(${VERSION})\\.zip)$`);
const installer = new RegExp(`^/shell/(?:v${VERSION}/)?(Aperdex\\.Setup\\.(${VERSION})\\.exe(?:\\.blockmap)?)$`);
const mobileModel = /^\/mobile-models\/(v\d+)\/((?:vision_mobile_int8|text_mobile_int8|face_det_mobile|face_rec_mobile)\.onnx|tokenizer\.json|SHA256SUMS\.txt)$/;
const forwardedHeaders = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];

function targetFor(path) {
  if (path === "/latest.json") return [`${RELEASES}/latest/download/update-manifest.json`, "manifest"];
  if (path === "/shell/latest.yml") return [`${RELEASES}/latest/download/latest.yml`, "feed"];
  let match = pinned.exec(path);
  if (match) return [tagged(match[1], "latest.yml"), "feed"];
  match = overlay.exec(path);
  if (match && match[1] === `v${match[3]}`) return [tagged(match[1], match[2]), "asset"];
  match = installer.exec(path);
  // The old blockmap filename contains its own version, even when requested from a newer feed.
  if (match) return [tagged(`v${match[2]}`, match[1]), "asset"];
  match = mobileModel.exec(path);
  if (match) return [tagged(`mobile-models-${match[1]}`, match[2]), "asset"];
  return null;
}

async function fetchRelease(upstream, options) {
  let url = new URL(upstream);
  for (let hop = 0; hop < 5; hop += 1) {
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !(url.hostname === "release-assets.githubusercontent.com" ||
        (url.hostname === "github.com" && url.pathname.startsWith("/Yanmouren-27/aperdex/releases/")))) {
      throw new Error("Unexpected GitHub redirect");
    }
    const response = await fetch(url, { ...options, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error("Missing upstream redirect");
    url = new URL(location, url);
  }
  throw new Error("Too many upstream redirects");
}

export default {
  async fetch(request) {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    const target = targetFor(new URL(request.url).pathname);
    if (!target) return new Response(null, { status: 404 });
    const [upstream, kind] = target;
    const headers = new Headers({ "Accept-Encoding": "identity" });
    if (kind === "asset") {
      for (const key of ["range", "if-range"]) {
        if (request.headers.has(key)) headers.set(key, request.headers.get(key));
      }
    }
    try {
      const response = await fetchRelease(upstream, { method: request.method, headers });
      if (![200, 206, 416].includes(response.status)) {
        await response.body?.cancel();
        return new Response(null, { status: response.status === 404 ? 404 : 502 });
      }
      const output = new Headers({ "X-Content-Type-Options": "nosniff" });
      for (const key of forwardedHeaders) if (response.headers.has(key)) output.set(key, response.headers.get(key));
      output.set("Cache-Control", kind === "asset" && response.status !== 416 ? "public, max-age=3600" : "no-store");
      if (kind === "manifest") output.set("Content-Type", "application/json; charset=utf-8");
      return new Response(request.method === "HEAD" ? null : response.body, { status: response.status, headers: output });
    } catch {
      return new Response(null, { status: 502 });
    }
  },
};
