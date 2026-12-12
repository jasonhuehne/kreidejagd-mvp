// Betrieb: sauber herunterfahren und Abstürze abfangen.
//
// Herunterfahren (SIGTERM vom Host bei Deploy/Neustart, SIGINT = Strg+C):
//   1. /health meldet 503 "shutting_down", damit der Load-Balancer keine neuen Besucher mehr schickt.
//   2. Keine neuen Verbindungen mehr; laufende Anfragen (z. B. Uploads) dürfen fertig werden.
//   3. Alle Spieler bekommen Schließ-Code 1012 ("Service Restart"). Das SDK zeigt "Server update, reconnecting…"
//      und verbindet selbst neu, sobald der neue Server läuft (bis zu 2 Minuten lang); der Host stellt den Raumzustand wieder her.
//   4. Eine laufende Sicherung darf fertig werden, dann Datenbank schreiben und schließen, Exit 0.
//   Dauert es länger als SHUTDOWN_TIMEOUT_MS (Standard 10 s), werden die restlichen Verbindungen getrennt.
//   Der Host muss dem Prozess etwas mehr Zeit geben (Fly: kill_timeout in fly.toml).
//
// Abstürze:
//   - Unerwarteter Fehler (uncaughtException): ins Log (level fatal) und kontrolliert beenden, Exit 1.
//     Der Zustand im Speicher ist danach nicht mehr verlässlich; der Host startet den Prozess neu (Fly: restart policy).
//   - Nicht abgefangenes Promise (unhandledRejection): ins Log (level error), der Server läuft weiter.
//     Ein einzelner vergessener catch soll nicht alle laufenden Spiele trennen.
"use strict";

function createLifecycle({ server, log, timeoutMs = 10000, steps = {}, exit = (code) => process.exit(code) }) {
  let state = "running";          // running | shutting_down
  let started = 0;
  const done = [];

  async function shutdown(reason, code = 0) {
    if (state !== "running") return;
    state = "shutting_down"; started = Date.now();
    log.info("Fahre herunter", { reason, code, timeoutMs });
    let finished = false;
    const finish = (how) => {
      if (finished) return; finished = true;
      for (const [name, fn] of [["backups", steps.stopBackups], ["store", steps.closeStore], ["pid", steps.removePidFile]]) {
        try { if (fn) fn(); } catch (e) { log.error(`Beim Herunterfahren: ${name} fehlgeschlagen`, { err: e }); }
      }
      log.info("Heruntergefahren", { how, ms: Date.now() - started, code });
      for (const fn of done) try { fn(); } catch { /* egal */ }
      exit(code);
    };
    const force = setTimeout(() => {
      log.warn("Herunterfahren dauert zu lange, trenne restliche Verbindungen", { timeoutMs });
      try { server.closeAllConnections && server.closeAllConnections(); } catch { /* egal */ }
      try { steps.terminateRelay && steps.terminateRelay(); } catch { /* egal */ }
      finish("timeout");
    }, timeoutMs);
    // Nicht unref: der Prozess soll auf jeden Fall nach timeoutMs enden

    try { steps.closeRelay && steps.closeRelay(); } catch (e) { log.error("Relay schließen fehlgeschlagen", { err: e }); }
    const httpClosed = new Promise((res) => server.close(() => res()));
    // Keep-Alive-Verbindungen schließen, sobald ihre letzte Anfrage fertig ist
    const idle = setInterval(() => { try { server.closeIdleConnections && server.closeIdleConnections(); } catch { /* egal */ } }, 250);
    try { server.closeIdleConnections && server.closeIdleConnections(); } catch { /* egal */ }
    await httpClosed;
    clearInterval(idle);
    if (steps.waitForBackup) { try { await steps.waitForBackup(); } catch { /* Fehler steht schon im Log */ } }
    clearTimeout(force);
    finish("clean");
  }

  function installSignalHandlers() {
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  }

  let rejections = 0;
  function installCrashHandlers() {
    process.on("uncaughtException", (err, origin) => {
      log.fatal("Unerwarteter Fehler, Server wird neu gestartet", { err, origin });
      if (state !== "running") { exit(1); return; } // Fehler während des Herunterfahrens: sofort raus
      shutdown("crash", 1);
    });
    process.on("unhandledRejection", (reason) => {
      rejections++;
      log.error("Nicht abgefangener Promise-Fehler", { err: reason instanceof Error ? reason : { message: String(reason) }, count: rejections });
    });
  }

  return {
    shutdown, installSignalHandlers, installCrashHandlers,
    get state() { return state; },
    get draining() { return state !== "running"; },
    onExit(fn) { done.push(fn); },
    stats: () => ({ unhandledRejections: rejections }),
  };
}

module.exports = { createLifecycle };
