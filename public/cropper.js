// Titelbild zuschneiden (Edit-Seite, "Upload picture"): Dialog mit festem Seitenverhältnis, ohne fremde Bibliothek.
// Bild ziehen (Maus, Finger), zoomen (Regler, Mausrad, zwei Finger, Tasten + / −), Pfeiltasten verschieben, 0 setzt zurück.
// Vorschau zeigt, wie das Bild auf der Spielseite (16:9) und auf Discover-/Dashboard-Karten (16:10, Mitte) aussieht
// (Standard fürs Titelbild; previews: [{ label, ratio, size }] für andere Bilder).
// Ergebnis: Blob (WebP, sonst JPEG), höchstens `width` Pixel breit und `maxBytes` groß. Der Server prüft Typ und Größe
// trotzdem selbst (lib/cover.js), das hier ist nur der bequeme Weg dorthin.
//   const blob = await Cropper.open(file, { aspect: 16 / 9, width: 1280, maxBytes: 1048576 });  // null = abgebrochen
// Profilbild: Cropper.open(file, { aspect: 1, width: 512, maxBytes: 262144, title: "…", previews: [{ label: "Profile", ratio: 1, size: 96 }] })
(function (global) {
  "use strict";
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); for (const [k, v] of Object.entries(props)) if (k.startsWith("aria-") || k === "role") n.setAttribute(k, v); n.append(...kids.filter(Boolean)); return n; };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const MAX_ZOOM = 5;

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => resolve({ img, url });
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read this picture. Please use a PNG, JPEG or WebP file.")); };
      img.src = url;
    });
  }

  const toBlob = (canvas, type, q) => new Promise((r) => canvas.toBlob(r, type, q));
  // Erst WebP (kleiner, behält Transparenz); Browser ohne WebP-Encoder (älteres Safari) liefern PNG → dann JPEG auf Weiß
  async function encode(src, maxBytes) {
    let canvas = src;
    for (let round = 0; round < 6; round++) {
      for (const q of [0.92, 0.85, 0.75, 0.65]) {
        let b = await toBlob(canvas, "image/webp", q);
        if (!b || b.type !== "image/webp") {
          const flat = document.createElement("canvas"); flat.width = canvas.width; flat.height = canvas.height;
          const fc = flat.getContext("2d"); fc.fillStyle = "#fff"; fc.fillRect(0, 0, flat.width, flat.height); fc.drawImage(canvas, 0, 0);
          b = await toBlob(flat, "image/jpeg", q);
        }
        if (b && b.size <= maxBytes) return b;
      }
      // Immer noch zu groß (sehr unruhiges Bild): kleiner rechnen
      const smaller = document.createElement("canvas");
      smaller.width = Math.max(1, Math.round(canvas.width * 0.8)); smaller.height = Math.max(1, Math.round(canvas.height * 0.8));
      const sc = smaller.getContext("2d"); sc.imageSmoothingQuality = "high"; sc.drawImage(canvas, 0, 0, smaller.width, smaller.height);
      canvas = smaller;
    }
    throw new Error("This picture is too detailed to save. Please try another one.");
  }

  async function open(file, { aspect = 16 / 9, width = 1280, maxBytes = 1024 * 1024, title = "Crop your cover picture",
    previews: pvList = [{ label: "Game page", ratio: 16 / 9 }, { label: "Discover card", ratio: 16 / 10 }] } = {}) {
    const { img, url } = await loadImage(file);
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih) { URL.revokeObjectURL(url); throw new Error("Couldn't read this picture."); }

    return new Promise((resolve) => {
      // Zustand: Bildpunkt in der Mitte des Rahmens (cx, cy, in Bildpixeln) und Zoom (1 = Bild füllt den Rahmen gerade)
      let cx = iw / 2, cy = ih / 2, zoom = 1;
      let W = 1, H = 1; // Rahmengröße in CSS-Pixeln (ändert sich mit der Fenstergröße)
      const base = () => Math.max(W / iw, H / ih);
      const scale = () => base() * zoom;

      const pic = el("img", { src: url, alt: "", draggable: false, className: "crop-img" });
      const stage = el("div", { className: "crop-stage", tabIndex: 0, role: "group",
        "aria-label": "Picture position. Drag or use the arrow keys to move, plus and minus to zoom, 0 to reset." }, pic, el("div", { className: "crop-grid", "aria-hidden": "true" }));
      stage.style.aspectRatio = String(aspect);
      stage.style.maxWidth = `calc(min(56vh, 420px) * ${aspect})`; // hohe Formate (quadratisch) nicht über den Bildschirm hinaus
      const range = el("input", { type: "range", min: "1", max: String(MAX_ZOOM), step: "0.01", value: "1", className: "crop-zoom", "aria-label": "Zoom" });
      const zoomBtn = (txt, label, f) => el("button", { type: "button", className: "btn small ghost", textContent: txt, title: label, "aria-label": label, onclick: () => { zoomAt(zoom * f); stage.focus(); } });
      const pv = ({ label, ratio, size = 120 }) => {
        const c = el("canvas", { className: "crop-pv", width: Math.round(size * 1.5), height: Math.round(size * 1.5 / ratio) });
        c.style.width = size + "px";
        return { c, ratio, box: el("figure", { className: "crop-pvbox" }, c, el("figcaption", { textContent: label })) };
      };
      const previews = pvList.map(pv);
      const saveBtn = el("button", { type: "button", className: "btn primary", textContent: "Save picture" });
      const cancelBtn = el("button", { type: "button", className: "btn", textContent: "Cancel" });
      const d = el("dialog", { className: "ui-dlg crop-dlg", "aria-label": title },
        el("h3", { textContent: title }),
        el("p", { className: "small muted crop-help", textContent: "Drag to move. Zoom with the slider, the mouse wheel or two fingers." }),
        stage,
        el("div", { className: "crop-zoomrow" }, zoomBtn("−", "Zoom out", 1 / 1.15), range, zoomBtn("+", "Zoom in", 1.15)),
        el("div", { className: "crop-previews", "aria-label": "Preview" }, ...previews.map(p => p.box)),
        el("div", { className: "row" }, cancelBtn, saveBtn));

      function fixBounds() {
        zoom = clamp(zoom, 1, MAX_ZOOM);
        const s = scale(), hw = W / s / 2, hh = H / s / 2;
        cx = clamp(cx, hw, iw - hw); cy = clamp(cy, hh, ih - hh);
      }
      let frame = 0;
      function render() {
        fixBounds();
        const s = scale();
        pic.style.width = iw * s + "px"; pic.style.height = ih * s + "px";
        pic.style.transform = `translate(${W / 2 - cx * s}px, ${H / 2 - cy * s}px)`;
        range.value = String(zoom);
        range.setAttribute("aria-valuetext", Math.round(zoom * 100) + "%");
        if (!frame) frame = requestAnimationFrame(drawPreviews);
      }
      // Ausschnitt in Bildpixeln
      function cropRect() { const s = scale(), sw = W / s, sh = H / s; return { sx: cx - sw / 2, sy: cy - sh / 2, sw, sh }; }
      function drawPreviews() {
        frame = 0;
        const { sx, sy, sw, sh } = cropRect();
        for (const { c, ratio } of previews) {
          // Karten schneiden das 16:9-Bild mittig auf ihr eigenes Format zu (object-fit: cover)
          let w = sw, h = sh;
          if (ratio > aspect) h = sw / ratio; else w = sh * ratio;
          const ctx = c.getContext("2d"); ctx.imageSmoothingQuality = "high";
          ctx.clearRect(0, 0, c.width, c.height);
          ctx.drawImage(img, sx + (sw - w) / 2, sy + (sh - h) / 2, w, h, 0, 0, c.width, c.height);
        }
      }
      function measure() { const r = stage.getBoundingClientRect(); W = r.width || 1; H = r.height || W / aspect; render(); }
      // Zoomen um einen Punkt des Rahmens (px, py): der Bildpunkt darunter bleibt stehen
      function zoomAt(z, px = W / 2, py = H / 2) {
        const s0 = scale(), ix = cx + (px - W / 2) / s0, iy = cy + (py - H / 2) / s0;
        zoom = clamp(z, 1, MAX_ZOOM);
        const s1 = scale(); cx = ix - (px - W / 2) / s1; cy = iy - (py - H / 2) / s1;
        render();
      }
      const moveBy = (dx, dy) => { const s = scale(); cx -= dx / s; cy -= dy / s; render(); };

      // Maus und Finger: ein Zeiger verschiebt, zwei Zeiger zoomen (Pinch) und verschieben zugleich
      const pts = new Map();
      let pinch = null;
      const local = (e) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      const pinchState = () => { const [a, b] = [...pts.values()]; return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, zoom }; };
      stage.addEventListener("pointerdown", (e) => {
        if (e.button > 0) return;
        stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, local(e)); stage.classList.add("dragging");
        if (pts.size === 2) pinch = pinchState();
        e.preventDefault(); stage.focus({ preventScroll: true });
      });
      stage.addEventListener("pointermove", (e) => {
        if (!pts.has(e.pointerId)) return;
        const prev = pts.get(e.pointerId), now = local(e);
        if (pts.size === 1) { pts.set(e.pointerId, now); moveBy(now.x - prev.x, now.y - prev.y); return; }
        pts.set(e.pointerId, now);
        if (pts.size === 2 && pinch) {
          const p = pinchState();
          moveBy(p.mx - pinch.mx, p.my - pinch.my);
          zoomAt(pinch.zoom * p.dist / pinch.dist, p.mx, p.my);
          pinch = { ...p, zoom: pinch.zoom, dist: pinch.dist };
        }
      });
      const up = (e) => { pts.delete(e.pointerId); pinch = pts.size === 2 ? pinchState() : null; if (!pts.size) stage.classList.remove("dragging"); };
      stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
      stage.addEventListener("wheel", (e) => { e.preventDefault(); const p = local(e); zoomAt(zoom * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), p.x, p.y); }, { passive: false });
      stage.addEventListener("keydown", (e) => {
        const step = e.shiftKey ? 50 : 10;
        const keys = { ArrowLeft: () => moveBy(step, 0), ArrowRight: () => moveBy(-step, 0), ArrowUp: () => moveBy(0, step), ArrowDown: () => moveBy(0, -step),
          "+": () => zoomAt(zoom * 1.1), "=": () => zoomAt(zoom * 1.1), "-": () => zoomAt(zoom / 1.1), "_": () => zoomAt(zoom / 1.1),
          "0": () => { zoom = 1; cx = iw / 2; cy = ih / 2; render(); } };
        if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
      });
      range.addEventListener("input", () => zoomAt(Number(range.value)));
      const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;

      let result = null;
      cancelBtn.onclick = () => d.close();
      saveBtn.onclick = async () => {
        saveBtn.disabled = true; saveBtn.textContent = "Saving…";
        try {
          const { sx, sy, sw, sh } = cropRect();
          const outW = Math.max(1, Math.round(Math.min(width, sw))), outH = Math.max(1, Math.round(outW / aspect)); // nie hochrechnen
          const c = document.createElement("canvas"); c.width = outW; c.height = outH;
          const ctx = c.getContext("2d"); ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
          result = await encode(c, maxBytes);
          d.close();
        } catch (err) {
          saveBtn.disabled = false; saveBtn.textContent = "Save picture";
          if (global.UI) global.UI.fail(null, err.message); else alert(err.message);
        }
      };
      d.addEventListener("close", () => { if (ro) ro.disconnect(); URL.revokeObjectURL(url); d.remove(); resolve(result); });

      document.body.append(d);
      d.showModal();
      measure();
      if (ro) ro.observe(stage);
      stage.focus();
    });
  }

  global.Cropper = { open };
})(window);
