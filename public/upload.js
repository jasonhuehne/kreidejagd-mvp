// Upload helpers shared by the dashboard (and its onboarding overlay) and the publish page: HTML file, ZIP or whole folder.
(function (global) {
  "use strict";
  const MB = 1048576;
  const size = (b) => b >= MB ? (b / MB).toFixed(b >= 100 * MB ? 0 : 1).replace(/\.0$/, "") + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";

  // Dropped files and folders: [{ path, file }]
  async function droppedFiles(dt) {
    const entries = [...dt.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (!entries.length) return [...dt.files].map(f => ({ path: f.name, file: f }));
    const out = [];
    async function walk(entry, prefix) {
      if (entry.isFile) { out.push({ path: prefix + entry.name, file: await new Promise((res, rej) => entry.file(res, rej)) }); return; }
      const reader = entry.createReader();
      for (;;) { // readEntries returns in batches
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walk(child, prefix + entry.name + "/");
      }
    }
    for (const e of entries) await walk(e, "");
    return out;
  }
  const pickedFrom = (input) => [...input.files].map(f => ({ path: f.webkitRelativePath || f.name, file: f }));

  async function toBase64(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // One file: sent as is (HTML or ZIP). Several files/folder: as a JSON file list.
  // limits = /api/me limits, api = fetch wrapper that throws with the server's error message.
  async function send(path, method, picked, limits, api) {
    const JUNK = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini|\.git|node_modules)(\/|$)|(^|\/)\._/;
    picked = picked.filter(p => !JUNK.test(p.path));
    const total = picked.reduce((n, p) => n + p.file.size, 0);
    const most = limits.spMaxBytes || limits.maxBytes; // the server checks the exact limit per game type
    if (total > most) throw new Error(`That's too big (${size(total)}, max ${size(most)} for a singleplayer game, ${size(limits.maxBytes)} for multiplayer).`);
    if (picked.length === 1) {
      const f = picked[0].file;
      const zip = /\.zip$/i.test(f.name) || /zip/.test(f.type);
      return api(path, { method, headers: { "content-type": zip ? "application/zip" : "text/html" }, body: f });
    }
    const mostFiles = limits.spMaxFiles || limits.maxFiles;
    if (picked.length > mostFiles) throw new Error(`Too many files (${picked.length}, max ${mostFiles}).`);
    const files = [];
    for (const p of picked) files.push({ path: p.path, content: await toBase64(p.file), encoding: "base64" });
    return api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ files }) });
  }

  global.Upload = { droppedFiles, pickedFrom, send, size, toBase64 };
})(window);
