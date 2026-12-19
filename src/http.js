import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
const assets = new Map();

function encodingFor(header = "") {
  const quality = new Map();
  for (const part of header.toLowerCase().split(",")) {
    const [name, q = "1"] = part.trim().split(/\s*;\s*q\s*=\s*/);
    quality.set(name, Number(q) || 0);
  }
  const weight = name => quality.get(name) ?? quality.get("*") ?? 0;
  const best = weight("br") >= weight("gzip") ? "br" : "gzip";
  return weight(best) > 0 && weight(best) >= (quality.get("identity") ?? 0) ? best : null;
}

async function respondWithCompression(req, res, statusCode, headers, body, asset = null) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const encoding = buf.length > 256 && !/^image\/(png|jpeg|x-icon)/.test(headers["Content-Type"])
    ? encodingFor(req.headers["accept-encoding"]) : null;
  let output = buf;
  if (encoding) {
    try {
      const compressed = asset?.[encoding] ?? (encoding === "br"
        ? brotli(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }) : gzip(buf));
      if (asset) asset[encoding] = compressed;
      output = await compressed;
      headers["Content-Encoding"] = encoding;
    } catch {
      if (asset) delete asset[encoding];
    }
  }
  if (res.destroyed) return;
  res.writeHead(statusCode, { ...headers, Vary: "Accept-Encoding", "Content-Length": output.length });
  res.end(output);
}


export async function serveStatic(req, res, url) {
  let filePath = "";
  if (url.pathname.startsWith("/docs/")) {
    filePath = path.join(".", url.pathname);
  } else {
    filePath = path.join("public", url.pathname === "/" ? "index.html" : url.pathname);
  }

  try {
    try {
      await fs.promises.access(filePath);
    } catch {
      filePath = path.join("public", "index.html");
    }
    const ext = path.extname(filePath);
    const mimeTypes = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".md": "text/markdown; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".svg": "image/svg+xml",
      ".ico": "image/x-icon"
    };
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) throw new Error("Not a file");
    const etag = `W/"${stat.size}-${stat.mtimeMs}-${stat.ctimeMs}"`;
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, { ETag: etag, Vary: "Accept-Encoding", "Cache-Control": "no-cache, must-revalidate" });
      return res.end();
    }
    let asset = assets.get(filePath);
    if (asset?.etag !== etag) {
      asset = { etag, content: await fs.promises.readFile(filePath) };
      assets.delete(filePath);
      if (asset.content.length <= 512 * 1024) {
        if (assets.size >= 24) assets.delete(assets.keys().next().value);
        assets.set(filePath, asset);
      }
    }
    const contentType = mimeTypes[ext] || "text/plain";
    // Disable persistent browser caching on static assets to ensure code updates load instantly
    const cacheControl = "no-cache, must-revalidate";

    return respondWithCompression(req, res, 200, {
      "Content-Type": contentType,
      "Cache-Control": cacheControl, ETag: etag
    }, asset.content, asset);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" });
    return res.end("Not Found");
  }
}

export { respondWithCompression };
