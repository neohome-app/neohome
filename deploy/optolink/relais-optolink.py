#!/usr/bin/env python3
"""Relais Optolink de NeoHome : met le cordon Viessmann (USB) à disposition de NeoHome par le réseau.

À installer sur la machine posée près de la chaudière quand NeoHome tourne ailleurs. Le relais ne comprend rien
à ce qui passe : il recopie les octets entre le cordon (4800 bauds, 8 bits, parité paire, 2 bits de stop) et
NeoHome, un seul à la fois. Python seul, rien à installer.

  relais-optolink.py [--port /dev/serial/by-id/…] [--listen 3002] [--allow 192.168.0.36[,…]]

--allow : seules ces adresses peuvent se connecter (celle de NeoHome). Sans lui, tout le réseau local le peut.
"""
import argparse, glob, os, re, select, socket, sys, termios, time


def log(*a):
    print(time.strftime("%d/%m %H:%M:%S"), *a, flush=True)


# Clés radio qu'on trouve souvent sur la même machine (Zigbee, Z-Wave, Thread) : jamais le cordon de la chaudière.
RADIOS = re.compile(r"conbee|dresden|sonoff|itead|zigbee|z-?wave|aeotec|zooz|skyconnect|nabu|texas_instruments|cc26|ezsp|zbt|raspbee", re.I)


def find_port():
    """Le cordon Viessmann : le seul port série, sinon le seul qui ne soit pas une clé radio (puce CH340 en priorité)."""
    ports = sorted(glob.glob("/dev/serial/by-id/*"))
    if len(ports) == 1:
        return ports[0]
    cords = [p for p in ports if not RADIOS.search(os.path.basename(p))]
    if len(cords) == 1:
        return cords[0]
    ch340 = [p for p in cords if "1a86" in os.path.basename(p)]
    if len(ch340) == 1:
        return ch340[0]
    raise SystemExit("Cordon introuvable ou plusieurs ports série : précise --port (ls /dev/serial/by-id/)" if ports else "Aucun cordon branché (rien dans /dev/serial/by-id/)")


def open_serial(port):
    fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    a = termios.tcgetattr(fd)
    a[0] = a[1] = a[3] = 0
    a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL | termios.PARENB | termios.CSTOPB
    a[4] = a[5] = termios.B4800
    a[6][termios.VMIN] = 0
    a[6][termios.VTIME] = 0
    termios.tcsetattr(fd, termios.TCSANOW, a)
    termios.tcflush(fd, termios.TCIOFLUSH)
    return fd


class Cord:
    """Le cordon, ouvert une fois et gardé : le rouvrir à chaque connexion ferait battre ses lignes de commande."""

    def __init__(self, port):
        self.port = port
        self.fd = None

    def get(self):
        if self.fd is None:
            self.fd = open_serial(self.port or find_port())
        else:
            termios.tcflush(self.fd, termios.TCIOFLUSH)
        return self.fd

    def drop(self):
        if self.fd is not None:
            try:
                os.close(self.fd)
            except OSError:
                pass
        self.fd = None


def serve(client, peer, cord, server):
    """Recopie dans les deux sens jusqu'à ce que NeoHome parte. Rend un nouveau client s'il en arrive un."""
    try:
        fd = cord.get()
    except (OSError, termios.error, SystemExit) as e:
        log("cordon inaccessible :", e)
        cord.drop()
        client.close()
        time.sleep(2)
        return None
    log("NeoHome relié depuis", peer)
    successor = None
    try:
        while True:
            ready, _, _ = select.select([client, fd, server], [], [], 30)
            if server in ready:
                # NeoHome a redémarré : sa nouvelle connexion remplace l'ancienne, restée ouverte de son côté.
                successor = server.accept()
                break
            if client in ready:
                try:
                    data = client.recv(512)
                except OSError:
                    data = b""
                if not data:
                    break
                os.write(fd, data)
            if fd in ready:
                data = os.read(fd, 512)
                if data:
                    try:
                        client.sendall(data)
                    except OSError:
                        break
    except OSError as e:
        # Le cordon a été débranché : on le rouvrira à la prochaine connexion.
        log("cordon perdu :", e)
        cord.drop()
    finally:
        if cord.fd is not None:
            try:
                os.write(cord.fd, b"\x04")  # rend la main au régulateur
            except OSError:
                cord.drop()
        client.close()
        log("NeoHome parti")
    return successor


def main():
    ap = argparse.ArgumentParser(description="Relais Optolink de NeoHome")
    ap.add_argument("--port", help="port série du cordon (par défaut : le seul de /dev/serial/by-id/)")
    ap.add_argument("--listen", type=int, default=3002, help="port réseau d'écoute (3002)")
    ap.add_argument("--bind", default="0.0.0.0")
    ap.add_argument("--allow", default="", help="adresses autorisées, séparées par des virgules")
    args = ap.parse_args()
    allow = {a.strip() for a in args.allow.split(",") if a.strip()}
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind((args.bind, args.listen))
    server.listen(2)
    log(f"relais Optolink à l'écoute sur {args.bind}:{args.listen}", f"(autorisés : {', '.join(sorted(allow))})" if allow else "(tout le réseau local)")
    cord = Cord(args.port)
    pending = None
    while True:
        client, addr = pending or server.accept()
        pending = None
        if allow and addr[0] not in allow:
            log("connexion refusée depuis", addr[0])
            client.close()
            continue
        client.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        client.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        pending = serve(client, addr[0], cord, server)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
