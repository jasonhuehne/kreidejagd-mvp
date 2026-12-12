// Minimaler S3-Client (Signatur V4) ohne Abhängigkeiten, für Sicherungen auf S3-kompatiblem Speicher:
// AWS S3, Cloudflare R2, Hetzner Object Storage, Backblaze B2, MinIO … Nur was die Sicherung braucht:
// Datei hochladen, herunterladen, auflisten, löschen. Pfad-Adressierung (<endpoint>/<bucket>/<key>).
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");

const sha256 = (d) => crypto.createHash("sha256").update(d).digest("hex");
const hmac = (k, d) => crypto.createHmac("sha256", k).update(d).digest();
// RFC 3986, wie S3 es erwartet
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

function createS3({ endpoint, bucket, region = "us-east-1", accessKeyId, secretAccessKey, now = () => new Date() }) {
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) throw new Error("S3 braucht endpoint, bucket, accessKeyId und secretAccessKey");
  const base = new URL(endpoint.replace(/\/$/, ""));

  // Signiert eine Anfrage und gibt { url, headers } zurück
  function sign(method, key, query = {}, payloadHash = sha256(""), extra = {}) {
    const d = now();
    const amzDate = d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const day = amzDate.slice(0, 8);
    const pathname = (base.pathname === "/" ? "" : base.pathname) + "/" + enc(bucket) + (key ? "/" + key.split("/").map(enc).join("/") : "");
    const qs = Object.keys(query).sort().map(k => enc(k) + "=" + enc(String(query[k]))).join("&");
    const headers = { host: base.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate, ...extra };
    const names = Object.keys(headers).map(h => h.toLowerCase()).sort();
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
    const canonical = [method, pathname, qs, names.map(n => `${n}:${lower[n]}\n`).join(""), names.join(";"), payloadHash].join("\n");
    const scope = `${day}/${region}/s3/aws4_request`;
    const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
    const kSign = hmac(hmac(hmac(hmac("AWS4" + secretAccessKey, day), region), "s3"), "aws4_request");
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${hmac(kSign, toSign).toString("hex")}`;
    return { url: `${base.protocol}//${base.host}${pathname}${qs ? "?" + qs : ""}`, headers };
  }

  function request(method, key, { query, body, bodyFile, payloadHash, extra, toFile } = {}) {
    return new Promise((resolve, reject) => {
      let hash = payloadHash || sha256(body || "");
      const size = bodyFile ? fs.statSync(bodyFile).size : body ? Buffer.byteLength(body) : 0;
      const ex = { ...extra };
      if (method === "PUT") ex["content-length"] = size;
      const { url, headers } = sign(method, key, query, hash, ex);
      const lib = url.startsWith("https:") ? https : http;
      const req = lib.request(url, { method, headers, timeout: 60000 }, (res) => {
        if (toFile && res.statusCode === 200) {
          const out = fs.createWriteStream(toFile);
          res.pipe(out);
          out.on("finish", () => resolve({ status: 200 }));
          out.on("error", reject); res.on("error", reject);
          return;
        }
        const chunks = [];
        res.on("data", c => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode >= 300 && !(method === "DELETE" && res.statusCode === 404)) {
            const code = (/<Code>([^<]*)<\/Code>/.exec(text) || [])[1] || "";
            return reject(new Error(`S3 ${method} ${key || bucket}: HTTP ${res.statusCode}${code ? " " + code : ""}`));
          }
          resolve({ status: res.statusCode, text });
        });
        res.on("error", reject);
      });
      req.on("timeout", () => req.destroy(new Error(`S3 ${method}: Zeitüberschreitung`)));
      req.on("error", reject);
      if (bodyFile) fs.createReadStream(bodyFile).on("error", reject).pipe(req);
      else req.end(body);
    });
  }

  return {
    async putFile(key, file) {
      // Prüfsumme vorab: funktioniert bei allen Anbietern (manche lehnen UNSIGNED-PAYLOAD ab)
      const hash = crypto.createHash("sha256");
      for await (const c of fs.createReadStream(file)) hash.update(c);
      await request("PUT", key, { bodyFile: file, payloadHash: hash.digest("hex"), extra: { "content-type": "application/gzip" } });
    },
    async getFile(key, file) { await request("GET", key, { toFile: file }); },
    async del(key) { await request("DELETE", key); },
    // Alle Schlüssel mit Präfix: [{ key, size, modified }]
    async list(prefix = "") {
      const out = [];
      let token;
      do {
        const query = { "list-type": 2, prefix, ...(token ? { "continuation-token": token } : {}) };
        const { text } = await request("GET", "", { query });
        for (const m of text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const tag = (t) => ((new RegExp(`<${t}>([^<]*)</${t}>`).exec(m[1]) || [])[1] || "");
          out.push({ key: tag("Key").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"), size: Number(tag("Size")), modified: tag("LastModified") });
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(text) ? ((/<NextContinuationToken>([^<]*)</.exec(text) || [])[1]) : null;
      } while (token);
      return out;
    },
    sign, // für Tests
  };
}

module.exports = { createS3 };
