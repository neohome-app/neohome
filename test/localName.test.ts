import { describe, expect, it } from "vitest";
import { lanAddresses, nameToAnnounce } from "../src/net/localName.js";

describe("nom neohome.local annoncé sur le réseau", () => {
  it("par défaut « neohome », quel que soit le nom de la machine", () => {
    expect(nameToAnnounce(undefined, "raspberrypi4")).toBe("neohome");
  });
  it("rien à annoncer si la machine s'appelle déjà ainsi : Avahi s'en charge", () => {
    expect(nameToAnnounce(undefined, "neohome")).toBeNull();
    expect(nameToAnnounce("NeoHome.local", "NEOHOME")).toBeNull();
  });
  it("un autre nom choisi, en minuscules, sans « .local »", () => {
    expect(nameToAnnounce("Maison.local", "raspberrypi")).toBe("maison");
  });
  it("« non » ou un nom impossible : rien", () => {
    for (const v of ["non", "false", "0", "", "a b", "-x", "é"]) expect(nameToAnnounce(v, "pi")).toBeNull();
  });
  it("les adresses de la maison seulement, sans boucle locale ni ponts Docker, triées", () => {
    const ifaces = {
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      eth0: [{ address: "192.168.1.20", family: "IPv4", internal: false }, { address: "fe80::1", family: "IPv6", internal: false }],
      wlan0: [{ address: "192.168.1.15", family: "IPv4", internal: false }],
      docker0: [{ address: "172.17.0.1", family: "IPv4", internal: false }],
      "br-1a2b": [{ address: "172.18.0.1", family: "IPv4", internal: false }],
    } as never;
    expect(lanAddresses(ifaces)).toEqual(["192.168.1.15", "192.168.1.20"]);
  });
});
