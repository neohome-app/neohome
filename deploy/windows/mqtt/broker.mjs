// Serveur MQTT local de NeoHome sous Windows (aedes, en mémoire), pour Zigbee2MQTT.
// Sous Linux, c'est le paquet mosquitto qui tient ce rôle. N'écoute que sur 127.0.0.1 : personne d'autre sur le réseau.
import net from "node:net";
import { Aedes } from "aedes";

const host = process.env.MQTT_HOST || "127.0.0.1";
const port = Number(process.env.MQTT_PORT || 1883);
const broker = await Aedes.createBroker();
const server = net.createServer(broker.handle);
server.on("error", (e) => {
  console.error(`Serveur MQTT : ${e.message}`);
  process.exit(1);
});
server.listen(port, host, () => console.log(`Serveur MQTT de NeoHome sur ${host}:${port}`));
const stop = () => server.close(() => broker.close(() => process.exit(0)));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
