const { chromium } = require('playwright');
function rnd(i, s) {
  let t = (Math.imul(i + 1, 2654435761) ^ Math.imul(s + 7, 1013904223)) >>> 0;
  t ^= t >>> 15; t = Math.imul(t, 2246822507) >>> 0;
  t ^= t >>> 13; t = Math.imul(t, 3266489909) >>> 0;
  t ^= t >>> 16; return (t >>> 0) / 4294967296;
}
const starAt = i => ({ x: 0.08 + rnd(i, 1) * 0.84, y: 0.1 + rnd(i, 2) * 0.8 });
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1100, height: 760 } });
  const a = await ctx.newPage(), c = await ctx.newPage();
  const errs = []; for (const p of [a, c]) p.on('pageerror', e => errs.push(e.message));
  await a.goto('http://localhost:8080/example-game.html');
  await a.waitForFunction(() => location.search.includes('room='));
  const link = a.url(); console.log('Einladungslink:', link);
  await c.goto(link);
  await c.waitForFunction(() => document.getElementById('status').textContent.includes('2 Spieler'), null, { timeout: 5000 });
  console.log('Tab B status:', await c.textContent('#status'));
  const box = await a.locator('#c').boundingBox();
  for (let i = 0; i < 10; i++) {
    const s = starAt(i);
    await a.mouse.move(box.x + s.x * box.width, box.y + s.y * box.height);
    await a.waitForTimeout(2200);
    if (i == 4) { await a.screenshot({ path: 'screenshots/tabA_mid.png' }); await c.screenshot({ path: 'screenshots/tabB_mid.png' }); }
  }
  await c.waitForTimeout(300);
  console.log('Tab B Punkte:', (await c.textContent('#board')).replace(/\s+/g, ' '));
  await c.screenshot({ path: 'screenshots/tabB_win.png' });
  await a.screenshot({ path: 'screenshots/tabA_win.png' });
  await c.waitForTimeout(3500);
  console.log('Nach Revanche Tab B:', (await c.textContent('#board')).replace(/\s+/g, ' '));
  await c.close(); await a.waitForTimeout(500);
  console.log('Tab A nach Schließen von B:', await a.textContent('#status'));
  console.log('Fehler:', errs);
  await b.close();
})();
