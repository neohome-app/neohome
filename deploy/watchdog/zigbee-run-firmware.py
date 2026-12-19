#!/usr/bin/env python3
"""Débloque une clé Zigbee Silicon Labs (EFR32, firmware EmberZNet) plantée après une coupure.

Même manœuvre que « ember-zli bootloader » → « Reset via DTR/RTS flipping » → « Exit bootloader » :
remise à zéro matérielle par les lignes DTR/RTS (la clé démarre dans son bootloader Gecko),
puis « 2 » au menu du bootloader pour relancer le firmware Zigbee.
Usage : zigbee-run-firmware.py /dev/serial/by-id/usb-SONOFF_…   (Zigbee2MQTT doit être arrêté)
"""
import sys
import time

import serial  # paquet python3-serial


def read_until(ser, token, timeout):
    end = time.time() + timeout
    buf = b""
    while time.time() < end:
        chunk = ser.read(256)
        if chunk:
            buf += chunk
            if token in buf:
                return True, buf
    return False, buf


def main(port):
    ser = serial.Serial()
    ser.port = port
    ser.baudrate = 115200
    ser.rtscts = False
    ser.timeout = 0.1
    ser.open()
    try:
        # Remise à zéro vers le bootloader (séquence d'ember-zli)
        ser.dtr, ser.rts = False, True
        time.sleep(0.1)
        ser.dtr, ser.rts = True, False
        time.sleep(0.5)
        ser.dtr, ser.rts = False, False
        time.sleep(0.3)
        ser.reset_input_buffer()
        for _ in range(2):
            ser.write(b"\n")
            ok, _ = read_until(ser, b"BL >", 1.5)
            if ok:
                break
        else:
            print("bootloader introuvable", file=sys.stderr)
            return 2
        ser.write(b"2")  # « run firmware »
        ok, _ = read_until(ser, b"~", 3)
        print("firmware relancé" if ok else "commande envoyée (pas de confirmation)")
        return 0
    finally:
        ser.close()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        sys.exit(1)
    sys.exit(main(sys.argv[1]))
