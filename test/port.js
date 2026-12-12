// Freier Test-Port. Der Test-Runner gibt jeder parallel laufenden Suite einen eigenen Bereich
// (TEST_PORT_BASE), damit sich gleichzeitig gestartete Server nicht in die Quere kommen.
"use strict";
module.exports = () => (Number(process.env.TEST_PORT_BASE) || 8000) + Math.floor(Math.random() * 900);
