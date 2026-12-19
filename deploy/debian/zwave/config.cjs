// Options du pilote Z-Wave JS pour NeoHome (paquet Debian).
// Les clés de sécurité du réseau viennent de /etc/neohome/zwave.env, créé à l'installation.
const env = process.env;
const keys = (pairs) => Object.fromEntries(pairs.filter(([, name]) => env[name]).map(([key, name]) => [key, env[name]]));

module.exports = {
  storage: { cacheDir: env.ZWAVE_CACHE || "/var/lib/neohome/zwave" },
  // Le journal va dans celui du système (journalctl -u neohome-zwave), pas dans des fichiers.
  logConfig: { enabled: true, level: env.ZWAVE_LOG_LEVEL || "info", logToFile: false },
  // Comme Z-Wave JS UI : l'état change dès qu'un ordre est accepté, sans attendre le rapport de l'appareil.
  emitValueUpdateAfterSetValue: true,
  securityKeys: keys([
    ["S0_Legacy", "KEY_S0_Legacy"],
    ["S2_Unauthenticated", "KEY_S2_Unauthenticated"],
    ["S2_Authenticated", "KEY_S2_Authenticated"],
    ["S2_AccessControl", "KEY_S2_AccessControl"],
  ]),
  securityKeysLongRange: keys([
    ["S2_Authenticated", "KEY_LR_S2_Authenticated"],
    ["S2_AccessControl", "KEY_LR_S2_AccessControl"],
  ]),
};
