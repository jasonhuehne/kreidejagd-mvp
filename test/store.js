// Speicher (lib/store.js): SQLite, Übernahme aus db.json, nur Geändertes schreiben, Abgleich, Protokoll-Obergrenze
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { createStore } = require("../lib/store");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lobbly-store-"));
const ok = (m) => console.log("  ✓ " + m);

// 1. Alte db.json wird übernommen und umbenannt
fs.writeFileSync(path.join(dir, "db.json"), JSON.stringify({
  users: { u1: { id: "u1", email: "a@x.io", createdAt: 1 } },
  games: { g1: { id: "g1", ownerId: "u1", title: "Alt", version: "v1", files: [], createdAt: 1, updatedAt: 1 } },
  oauth: { tokens: { t1: { userId: "u1" } } },
  settings: { reportThreshold: 3 },
  audit: [{ at: 2, action: "b" }, { at: 1, action: "a" }],
  notifications: [{ id: "n1", read: false }],
}));
let s = createStore(dir);
assert.strictEqual(s.userById("u1").email, "a@x.io");
assert.strictEqual(s.gameById("g1").title, "Alt");
assert.strictEqual(s.bucket("tokens").get("t1").userId, "u1");
assert.strictEqual(s.getSettings().reportThreshold, 3);
assert.deepStrictEqual(s.audit().map(e => e.action), ["b", "a"]);
assert.ok(!fs.existsSync(path.join(dir, "db.json")) && fs.existsSync(path.join(dir, "db.json.migrated")));
ok("db.json übernommen");

// 2. Änderungen, Löschungen und Logs überleben einen Neustart
s.updateUser("u1", { handle: "ann" });
s.createUser({ id: "u2", email: "b@x.io", createdAt: 2 });
s.bucket("tokens").del("t1");
s.addAudit({ at: 3, action: "c" });
s.addMail({ id: "m1", at: 3, to: "a@x.io" });
s.markNotificationsRead();
s.gameById("g1").views = 7; // ohne save(): erst der Abgleich beim Schließen schreibt es
s.close();
s = createStore(dir);
assert.strictEqual(s.userById("u1").handle, "ann");
assert.strictEqual(s.countUsers(), 2);
assert.strictEqual(s.bucket("tokens").get("t1"), null);
assert.deepStrictEqual(s.audit().map(e => e.action), ["c", "b", "a"]);
assert.strictEqual(s.mails()[0].id, "m1");
assert.strictEqual(s.notifications()[0].read, true);
assert.strictEqual(s.gameById("g1").views, 7);
ok("Neustart behält alles, auch Änderungen ohne save()");

// 3. Nur Geändertes wird geschrieben
assert.strictEqual(s.flush(), 0);
s.updateUser("u2", { handle: "bob" });
assert.strictEqual(s.flush(), 1);
ok("Abgleich schreibt nur geänderte Einträge");

// 4. Account löschen räumt Sitzungen mit auf
s.putSession("h1", { userId: "u2", exp: Date.now() + 1e6 });
s.deleteUser("u2");
s.close();
s = createStore(dir);
assert.strictEqual(s.userById("u2"), null);
assert.strictEqual(s.getSession("h1"), null);
ok("Löschen bleibt gelöscht");

// 5. Protokoll hat eine Obergrenze, auch in der Datei
const N = 50005;
for (let i = 0; i < N; i++) s.addAudit({ at: i, action: "x" + i });
s.close();
s = createStore(dir);
assert.strictEqual(s.allAudit().length, 50000);
assert.strictEqual(s.allAudit()[0].action, "x" + (N - 1));
const rows = s.db.prepare("SELECT COUNT(*) AS n FROM logs WHERE coll = 'audit'").get().n;
assert.strictEqual(rows, 50000);
ok("Protokoll auf 50.000 Einträge begrenzt");
s.close();

fs.rmSync(dir, { recursive: true, force: true });
console.log("\nAlle Prüfungen bestanden.");
