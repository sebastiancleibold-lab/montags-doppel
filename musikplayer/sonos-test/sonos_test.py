#!/usr/bin/env python3
"""Durchklang – Sonos-Test für überlappende Übergänge.

Mischt zwei Titel live auf diesem Rechner und schickt den fertigen Mix als
einen durchgehenden WAV-Strom an die Sonos-Lautsprecher. Bedient wird alles
im Browser unter http://127.0.0.1:8899. Musikdateien werden nur gelesen.
Braucht nur Python 3.8+ und unter macOS das eingebaute afconvert.

Aufruf:  python3 sonos_test.py [Musikordner] [--box IP]
"""
import argparse, array, bisect, html, itertools, json, math, operator, os, re, secrets, shutil
import socket, struct, subprocess, sys, tempfile, threading, time, urllib.request, webbrowser
from concurrent.futures import ThreadPoolExecutor
try:
    import warnings
    warnings.simplefilter('ignore', DeprecationWarning)
    import audioop               # schnelles Mischen, bis Python 3.12 dabei
except ImportError:
    audioop = None
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
import xml.etree.ElementTree as ET

RATE, BLOCK = 44100, 2205            # 50 ms je Block
MAX_LAUT = 40                        # höher lässt sich der Test nicht stellen
START_LAUT = 12
FORMATE = ('.mp3', '.m4a', '.wav', '.aif')
AVT, RC, ZGT = 'AVTransport', 'RenderingControl', 'ZoneGroupTopology'


# ---------- Takt erkennen ----------
HOP = 441                            # 10 ms


def einschwingen(pegel):
    """Lautheitssprünge je 10 ms, auf Mittelwert 1 gebracht."""
    grund = max(30.0, .02 * max(pegel, default=0))
    l = [math.log(1 + x / grund) for x in pegel]
    o = [0.0, 0.0] + [max(0.0, l[i] - max(l[i - 1], l[i - 2])) for i in range(2, len(l))]
    m = sum(o) / max(1, len(o))
    return [x / m for x in o] if m else o


def analysieren(pcm):
    """Liefert Schläge (Sekunden), Tempo, hörbaren Bereich und Lautheit."""
    mono = audioop.tomono(memoryview(pcm).cast('B'), 2, .5, .5)
    def tiefpass(x, b):
        return audioop.ratecv(x, 2, 1, RATE, RATE, None, 1, b)[0]
    def pegel(x):
        x = memoryview(x)
        return [audioop.rms(x[i:i + 2 * HOP], 2) for i in range(0, len(x) - 2 * HOP + 1, 2 * HOP)]
    voll = pegel(mono)
    n = len(voll)
    hell = sorted(pegel(audioop.add(mono, audioop.mul(tiefpass(mono, 70), 2, -1), 2)))[n // 2:]
    laut = (sum(x * x for x in hell) / max(1, len(hell))) ** .5      # ohne Bass, lautere Hälfte
    hoerbar = [i for i, x in enumerate(voll) if x > max(60, laut * .03)]
    a = dict(anfang=hoerbar[0] / 100 if hoerbar else 0, ende=(hoerbar[-1] + 1) / 100 if hoerbar else n / 100,
             laut=laut, spitze=audioop.max(mono, 2), schlaege=[], bpm=0, fest=0)
    if n < 1500 or not hoerbar:
        return a
    tief = tiefpass(tiefpass(mono, 40), 40)
    hoch = audioop.add(mono, audioop.mul(tiefpass(mono, 2), 2, -1), 2)
    ot, oh, ov = einschwingen(pegel(tief)), einschwingen(pegel(hoch)), einschwingen(voll)
    n = min(n, len(ot), len(oh))
    o = [2 * min(ot[i], 12) + min(oh[i], 12) + min(ov[i], 12) for i in range(n)]
    summe, s = [0.0], 0.0
    for x in o:
        s += x
        summe.append(s)
    o = [max(0.0, x - (summe[min(n, i + 21)] - summe[max(0, i - 20)]) / (min(n, i + 21) - max(0, i - 20))) for i, x in enumerate(o)]
    # leicht glätten, damit Schläge zwischen zwei Rastern nicht verloren gehen
    g = [.5 * o[max(0, i - 1)] + o[i] + .5 * o[min(n - 1, i + 1)] for i in range(n)]
    streu = (sum(x * x for x in g) / n) ** .5 or 1
    g = [x / streu for x in g]
    # Tempo: Selbstähnlichkeit über einen, zwei und vier Schläge
    def ak(l):
        return sum(map(operator.mul, g, itertools.islice(g, l, None))) / (n - l)
    k = [ak(l) if l < n else 0 for l in range(410)]
    def guete(l):
        best = lambda x: max(k[max(0, round(x) - 1):round(x) + 2] or [0])
        return (k[l] + best(2 * l) + best(4 * l)) * math.exp(-.5 * (math.log2(6000 / l / 120) / .9) ** 2)
    p = max(range(30, 101), key=guete)
    # Schläge verfolgen (dynamische Programmierung nach Ellis)
    lo, hi = p // 2, 2 * p
    strafe = [-150 * math.log((hi - j) / p) ** 2 for j in range(hi - lo + 1)]      # Abstand hi … lo
    punkte, vor = [0.0] * hi + g, [-1] * (hi + n)
    for i in range(hi, hi + n):
        w = list(map(operator.add, punkte[i - hi:i - lo + 1], strafe))
        b = max(w)
        if b > 0:
            punkte[i] += b
            vor[i] = i - hi + w.index(b)
    i = max(range(hi + n - 2 * p, hi + n), key=punkte.__getitem__)
    roh = []
    while i >= hi:
        roh.append(i - hi)
        i = vor[i]
    roh.reverse()
    if len(roh) < 24:
        return a
    # Zwischen den Schlägen mehr Bass als auf ihnen: um einen halben Schlag versetzen
    staerke = lambda q, f: max(q[max(0, int(f) - 2):int(f) + 3] or [0])
    auf = sum(staerke(ot, f) for f in roh)
    zwischen = sum(staerke(ot, (x + y) / 2) for x, y in zip(roh, roh[1:]))
    if zwischen > 1.4 * auf:
        roh = [(x + y) / 2 for x, y in zip(roh, roh[1:])]
    # Feinlage: Schwerpunkt des Anschlags, danach Gerade durch je 17 Schläge
    fein = []
    for f in roh:
        f = int(f)
        t = range(max(0, f - 3), min(n, f + 4))
        m = max(t, key=lambda i: g[i]) if t else f
        w = [(i, g[i]) for i in range(max(0, m - 1), min(n, m + 2))]
        s = sum(x for _, x in w)
        fein.append(sum(i * x for i, x in w) / s if s > .3 else float(f))
    glatt, rest = [], []
    for i in range(len(fein)):
        u = max(0, min(i - 8, len(fein) - 17))
        y = fein[u:u + 17]
        m, my = (len(y) - 1) / 2, sum(y) / len(y)
        b = sum((j - m) * v for j, v in enumerate(y)) / sum((j - m) ** 2 for j in range(len(y)))
        glatt.append((my + b * (i - u - m)) / 100)
        rest.append((sum((v - my - b * (j - m)) ** 2 for j, v in enumerate(y)) / len(y)) ** .5 * 10)
    abst = sorted(y - x for x, y in zip(glatt, glatt[1:]))
    a.update(schlaege=glatt, wackeln=rest, bpm=60 / abst[len(abst) // 2],
             tief=[staerke(ot, f) for f in roh], hoch=[staerke(oh, f) for f in roh],
             kontrast=[staerke(g, f) / (.15 + sum(g[int(f):int(f) + p]) / p * 2) for f in roh])
    a['fest'] = sum(gleichmaessig(a, i, 16) for i in range(len(roh))) / len(roh)
    return a


def strecken(pcm, ab, dauer, quelle):
    """Spielt pcm ab Bild `ab` so, dass zur Ausgabezeit t die Stelle quelle(t) erklingt.

    Ändert das Tempo ohne die Tonhöhe: Wo der Titel mehr als 10 ms abweicht, springt er
    um 5 bis 20 ms auf die ähnlichste Stelle und blendet dorthin über. Gibt das Ergebnis
    und das Bild zurück, an dem der unveränderte Titel nahtlos weitergeht.
    """
    aus, c, o, lang, ende = array.array('h'), ab, 0, 882, len(pcm) // 2
    def mono(a, b):
        return audioop.tomono(pcm[2 * a:2 * b].tobytes(), 2, .5, .5)
    while o < dauer * RATE and c + 4 * lang < ende:
        soll = int(quelle(o / RATE) * RATE)
        ab_ = c - soll
        neu = None
        if abs(ab_) > 441:
            a, b = (soll - 441, soll + 220) if ab_ > 0 else (soll - 220, soll + 441)
            if a >= 0 and b + lang < ende:
                ziel, muster = mono(a, b + lang), mono(c, c + lang)
                neu = a + (audioop.findfit(ziel, muster)[0] if audioop.rms(muster, 2) > 20 and audioop.rms(ziel, 2) > 20 else (b - a) // 2)
        if neu is None:
            aus.extend(pcm[2 * c:2 * (c + lang)])
            c += lang
        else:
            x, y = pcm[2 * c:2 * (c + lang)], pcm[2 * neu:2 * (neu + lang)]
            aus.extend(int(p + (q - p) * (n >> 1) / lang) for n, (p, q) in enumerate(zip(x, y)))
            c = neu + lang
        o += lang
    return aus, c


def stuetz(xs, ys):
    """Stückweise lineare Abbildung, außen mit Steigung 1 fortgesetzt."""
    def f(x):
        if x <= xs[0]:
            return ys[0] + x - xs[0]
        if x >= xs[-1]:
            return ys[-1] + x - xs[-1]
        i = bisect.bisect_right(xs, x)
        return ys[i - 1] + (x - xs[i - 1]) * (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1])
    return f


class PasstNicht(Exception):
    pass


def mitte(l):
    return sorted(l)[len(l) // 2]


def zahl(x):
    return f'{x:.1f}'.replace('.', ',')


def gleichmaessig(a, i, n):
    """Trägt der Titel ab Schlag i über n Schläge einen klaren, stetigen Takt?"""
    w, k = a['wackeln'][i:i + n], a['kontrast'][i:i + n]
    return len(w) == n and mitte(w) <= 24 and mitte(k) >= 1.7


def takt_plan(a, b, jetzt, stelle, sekunden):
    """Sucht Einsatz und Tempo, damit Titel b im Takt von a beginnt."""
    A, B = a['schlaege'], b['schlaege']
    for t, wer in ((a, 'laufende'), (b, 'neue')):
        if t['fest'] < .2:
            raise PasstNicht(f'der {wer} Titel hat keinen gleichmäßigen Takt')
    j = bisect.bisect_left(A, jetzt)
    if len(A) - j < 16:
        raise PasstNicht('der laufende Titel ist gleich zu Ende')
    pa = (A[min(len(A) - 1, j + 16)] - A[j]) / (min(len(A) - 1, j + 16) - j)
    n = max(4, 4 * round(sekunden / pa / 4))
    n = min(n, 4 * ((len(A) - 1 - j - 11) // 4))
    if n < 4:
        raise PasstNicht('der laufende Titel ist gleich zu Ende')
    j = next((x for x in range(j, j + 9, 2) if gleichmaessig(a, x, n)), None)     # notfalls kurz warten
    if j is None:
        raise PasstNicht('der laufende Titel hat hier keinen gleichmäßigen Takt')
    # Halbes und doppeltes Tempo passen ebenfalls aufeinander
    pb = 60 / b['bpm']
    faktor = min((1, 2, .5), key=lambda f: abs(math.log(pb * f / pa)))
    if abs(math.log(pb * faktor / pa)) > math.log(1.08):
        raise PasstNicht(f"Tempo zu verschieden ({zahl(60 / pa)} und {zahl(b['bpm'])} Schläge pro Minute)")
    if faktor == .5:                 # b hat halb so viele Schläge: Zwischenschläge ergänzen
        zw = lambda l: [x for p, q in zip(l, l[1:]) for x in (p, (p + q) / 2)]
        B = zw(B)
        wb = dict(b, **{k: [x for x in b[k] for _ in (0, 1)][:len(B)] for k in ('wackeln', 'kontrast')},
                  **{k: [y for x in b[k] for y in (x, 0)][:len(B)] for k in ('tief', 'hoch')})
    else:
        wb = b
    f = max(1, int(faktor))
    am_anfang = stelle < b['anfang'] + 1
    i0 = bisect.bisect_left(B, max(stelle, b['anfang'] - .03))
    grenze = stelle + (30 if am_anfang else 8)
    i = next((i for i in range(i0, len(B) - n * f - 1) if B[i] <= grenze and gleichmaessig(wb, i, n * f)), None)
    if i is None:
        raise PasstNicht('der neue Titel hat am Einstieg keinen gleichmäßigen Takt')
    # Betonung innerhalb von vier Schlägen übereinanderlegen (Bassdrum auf Bassdrum)
    def muster(d, von, schritt, k):
        m = [sum(d[k][von + p * schritt:von + n * schritt:4 * schritt]) for p in range(4)]
        s = sum(m) / 4
        return [x - s for x in m]
    def aehnlich(v, u):
        su = 0
        for k in ('tief', 'hoch'):
            x, y = muster(a, j + v, 1, k), muster(wb, i + u, f, k)
            na, nb = math.hypot(*x), math.hypot(*y)
            su += sum(p * q for p, q in zip(x, y)) / (na * nb) if na and nb else 0
        return su
    v, u = max(((v, u) for v in range(4) for u in range(f)), key=lambda z: aehnlich(*z) - .02 * (z[0] + z[1]))
    j, i = j + v, i + u
    ta = [A[j + k] - A[j] for k in range(n + 1)]
    tb = [B[i + k * f] for k in range(n + 1)]
    # Nach dem Übergang gleitet der neue Titel in 8 s zu seinem eigenen Tempo zurück
    rate = (tb[-1] - tb[-5]) / (ta[-1] - ta[-5])
    xs, ys = ta[:], tb[:]
    for k in range(1, 33):
        xs.append(xs[-1] + .25)
        ys.append(ys[-1] + .25 * (rate + (1 - rate) * (k - .5) / 32))
    return dict(start=A[j], dauer=ta[-1], xs=xs, ys=ys, schlaege=n, bpm=60 * n / ta[-1],
                tempo=(tb[-1] - tb[0]) / ta[-1], einstieg=tb[0], faktor=faktor)


# ---------- Mischer ----------
def mischen(teile):
    """Addiert Blöcke; jeder Teil ist (Samples, Pegel am Anfang, Pegel am Ende)."""
    if not teile:
        return array.array('h', bytes(4 * BLOCK))
    if len(teile) == 1 and teile[0][1] == teile[0][2] == 1:
        return teile[0][0]
    if not audioop:
        aus = [0] * (2 * BLOCK)
        for teil, a, b in teile:
            schritt = (b - a) / BLOCK
            for n in range(2 * BLOCK):
                aus[n] += teil[n] * (a + schritt * (n >> 1))
        return array.array('h', [max(-32768, min(32767, int(x))) for x in aus])
    summe, stufen = None, 45          # Pegel ändert sich in Schritten von rund 1 ms
    for teil, a, b in teile:
        roh = teil.tobytes()
        if a == b:
            roh = roh if a == 1 else audioop.mul(roh, 2, a)
        else:
            k = len(roh) // stufen
            roh = b''.join(audioop.mul(roh[n * k:(n + 1) * k], 2, a + (b - a) * (n + .5) / stufen) for n in range(stufen))
        summe = roh if summe is None else audioop.add(summe, roh, 2)
    p = array.array('h')
    p.frombytes(summe)
    return p


class Deck:
    def __init__(self):
        self.pos, self.name, self.an, self.laedt = 0, '', False, False
        self.pegel = 1.0
        self.auflegen(array.array('h'))

    def auflegen(self, pcm):
        self.original, self.takt0 = pcm, None
        self.zurueck()

    def zurueck(self):
        """Wieder der unveränderte Titel statt der angepassten Fassung."""
        self.pcm, self.takt, self.versatz, self.filter = self.original, self.takt0, 0.0, None

    def zielpegel(self):
        """Macht laute Titel leiser, damit alle etwa gleich laut sind."""
        t = self.takt0
        return max(.3, min(1.5, 7000 / t['laut'], 28000 / max(1, t['spitze']))) if t and t['laut'] else 1.0

    def stelle(self):
        return max(0.0, self.pos / 2 / RATE + self.versatz)


class Mischer:
    """Erzeugt im Echtzeittakt Blöcke; jeder Zuhörer bekommt dieselben."""
    def __init__(self):
        self.sperre = threading.Condition()
        self.decks = [Deck(), Deck()]
        self.regler = 0.0            # 0 = nur A, 1 = nur B
        self.fahrt = None            # (Ziel, Schritt je Sample)
        self.im_takt = True          # abgestimmte Übergänge statt einfachem Überblenden
        self.plan = None             # wartet auf den richtigen Schlag
        self.tausch = False          # beim Übergang den Bass von A nach B übergeben
        self.plant, self.hinweis = False, ''
        self.piep = 0                # restliche Piep-Samples
        self.bloecke, self.nr = {}, 0
        self.laeuft = True
        self.spaet = 0.0             # größter Rückstand des Mischers in Sekunden

    def starten(self):
        threading.Thread(target=self._takt, daemon=True).start()

    def laden(self, i, pfad):
        d = self.decks[i]
        with self.sperre:
            if d.laedt:
                raise ValueError('Hier wird gerade schon ein Titel geladen')
            d.laedt = True
        try:
            pcm = dekodieren(pfad)
            with self.sperre:
                # Ein hörbarer Titel läuft bis hierher weiter, danach direkt der neue
                d.an = d.an and self.hoerbar(i)
                self.abbrechen()
                d.auflegen(pcm)
                d.pos, d.name = 0, os.path.basename(pfad)
        finally:
            d.laedt = False
        if audioop:
            threading.Thread(target=self._untersuchen, args=(d, pcm), daemon=True).start()

    def _untersuchen(self, d, pcm):
        # Eigener Prozess, damit das Rechnen den laufenden Ton nicht aufhält
        try:
            r = subprocess.run([sys.executable, '-W', 'ignore', os.path.abspath(__file__), '--takt'],
                               input=pcm.tobytes(), stdout=subprocess.PIPE, timeout=120)
            t = json.loads(r.stdout)
        except (OSError, ValueError, subprocess.SubprocessError) as e:
            print('Takt nicht untersucht:', e, flush=True)
            t = dict(anfang=0, ende=len(pcm) / 2 / RATE, laut=0, spitze=1, schlaege=[], bpm=0, fest=0)
        with self.sperre:
            if d.original is pcm:
                d.takt0 = t
                if d.pcm is pcm:
                    d.takt = t

    def abbrechen(self):
        if self.plan:
            self.plan['b'].zurueck()
            self.plan['b'].pos = self.plan['alt']
            self.plan, self.hinweis = None, 'Übergang abgebrochen.'

    def hoerbar(self, i):
        return (1 - self.regler if i == 0 else self.regler) > .02 or bool(self.fahrt)

    def start(self, i):
        with self.sperre:
            d, anderer = self.decks[i], self.decks[1 - i]
            self.abbrechen()
            if d.an:
                d.an = False
                return
            if not len(d.pcm):
                raise ValueError('Hier liegt noch kein Titel')
            if d.pos >= len(d.pcm):
                d.zurueck()
                d.pos = 0
            d.an = True
            if not anderer.an:           # sonst bliebe der Titel stumm
                self.fahrt, self.regler = None, float(i)

    def springen(self, i, sek):
        with self.sperre:
            self.abbrechen()
            d = self.decks[i]
            d.zurueck()
            d.pos = max(0, min(len(d.pcm) - 2, int(sek * RATE) * 2)) if len(d.pcm) else 0

    def uebergang(self, sekunden):
        with self.sperre:
            if self.plan or self.plant:
                raise ValueError('Der Übergang ist schon vorbereitet')
            self.plant = True
        try:
            grund = self._im_takt(sekunden) if self.im_takt else 'diese Art ist eingestellt'
            if grund:
                self._ueberblenden(sekunden)
                self.hinweis = 'Nur überblendet: ' + grund + '.'
        finally:
            self.plant = False

    def _im_takt(self, sekunden):
        """Bereitet den Einsatz auf dem Schlag vor; gibt sonst den Hinderungsgrund zurück."""
        with self.sperre:
            if self.fahrt:
                raise ValueError('Es läuft schon ein Übergang')
            ziel = 0 if self.regler >= .5 else 1
            b, a = self.decks[ziel], self.decks[1 - ziel]
            if not len(b.pcm):
                raise ValueError('Auf dem anderen Plattenspieler liegt noch kein Titel')
            if not a.an:
                return 'es lief kein anderer Titel'
            if b.an:
                return 'der andere Titel lief schon'
            if not audioop:
                return 'dieses Python kann den Takt nicht untersuchen'
            self.hinweis = ''
        bis = time.monotonic() + 20      # frisch aufgelegt: auf die Untersuchung warten
        while not (a.takt and b.takt0) and time.monotonic() < bis:
            self.hinweis = 'Der Takt wird noch gesucht.'
            time.sleep(.1)
        with self.sperre:
            if not a.takt or not b.takt0:
                return 'die Untersuchung der Titel dauert zu lange'
            if not a.an:
                return 'der laufende Titel wurde angehalten'
            stelle = b.stelle()
            if stelle >= len(b.original) / 2 / RATE - 20:
                stelle = 0.0
            a_pcm, a_pos, b_pcm, ta, tb = a.pcm, a.pos, b.original, a.takt, b.takt0
        try:
            p = takt_plan(ta, tb, a_pos / 2 / RATE + 1.5, stelle, sekunden)
        except PasstNicht as e:
            return str(e)
        quelle = stuetz(p['xs'], p['ys'])
        neu, weiter = strecken(b_pcm, int(p['einstieg'] * RATE), p['xs'][-1], quelle)
        start = int(p['start'] * RATE)
        bloecke, stille = divmod(start - a_pos // 2, BLOCK)
        pcm = array.array('h', bytes(4 * stille))
        pcm.extend(neu)
        pcm.extend(b_pcm[2 * weiter:])
        versatz = (len(b_pcm) - len(pcm)) / 2 / RATE
        zurueck = stuetz(p['ys'], [x + stille / RATE for x in p['xs']])
        erster = bisect.bisect_left(tb['schlaege'], p['einstieg'] - .01)
        takt = dict(tb, schlaege=[zurueck(x) for x in tb['schlaege'][erster:]], anfang=0.0, ende=tb['ende'] - versatz,
                    **{k: tb[k][erster:] for k in ('wackeln', 'kontrast', 'tief', 'hoch')})
        with self.sperre:
            if a.pcm is not a_pcm or not a.an or b.original is not b_pcm or b.an or self.fahrt or \
                    a.pos > a_pos + 2 * BLOCK * bloecke or (a.pos - a_pos) % (2 * BLOCK):
                return 'die Vorbereitung kam zu spät'
            alt = b.pos
            b.pcm, b.pos, b.takt, b.versatz = pcm, 0, takt, versatz
            self.plan = dict(a=a, b=b, pos=a_pos + 2 * BLOCK * bloecke, alt=alt, ziel=float(ziel),
                             schritt=1 / (p['dauer'] * RATE))
            proz = (p['tempo'] - 1) * 100
            self.hinweis = (f"Im Takt: {p['schlaege']} Schläge bei {zahl(p['bpm'])} pro Minute, neuer Titel " +
                            ('im eigenen Tempo' if abs(proz) < .1 else f"{zahl(abs(proz))} % {'schneller' if proz > 0 else 'langsamer'}") +
                            {1: '', 2: ', mit doppeltem Takt', .5: ', mit halbem Takt'}[p['faktor']] +
                            f", Einstieg bei {int(p['einstieg'] // 60)}:{int(p['einstieg'] % 60):02d}.")
        return ''

    def _ueberblenden(self, sekunden):
        with self.sperre:
            ziel = 0.0 if self.regler >= .5 else 1.0
            neu, alt = self.decks[int(ziel)], self.decks[1 - int(ziel)]
            if not len(neu.pcm):
                raise ValueError('Auf dem anderen Plattenspieler liegt noch kein Titel')
            if self.fahrt:
                raise ValueError('Es läuft schon ein Übergang')
            if not neu.an and neu.pos >= len(neu.pcm) - 2 * RATE:
                neu.zurueck()
                neu.pos = 0
            neu.an, self.tausch = True, False
            if not alt.an:
                sekunden = 0
            self.fahrt = (ziel, 1 / (max(.05, sekunden) * RATE))

    def _bass(self, d, teil, w0, w1):
        """Lässt vom Bass (unter rund 200 Hz) nur den Anteil w durch."""
        roh = teil.tobytes()
        tief, d.filter = audioop.ratecv(roh, 2, 2, RATE, RATE, d.filter, 1, 35)
        if w0 == w1 == 1:
            return teil
        minus = array.array('h')
        minus.frombytes(tief)
        p = mischen([(teil, 1, 1), (minus, w0 - 1, w1 - 1)])
        return p

    def _block(self):
        p = self.plan
        if p:
            if not p['a'].an or p['a'].pos > p['pos']:
                self.abbrechen()
            elif p['a'].pos == p['pos']:
                p['b'].an, p['a'].filter, p['b'].filter = True, None, None
                self.regler, self.fahrt, self.tausch, self.plan = 1 - p['ziel'], (p['ziel'], p['schritt']), True, None
        r0 = self.regler
        if self.fahrt:
            ziel, s = self.fahrt
            weg = s * BLOCK
            self.regler = min(ziel, r0 + weg) if ziel > r0 else max(ziel, r0 - weg)
        r1 = self.regler
        teile = []
        for i, d in enumerate(self.decks):
            v0, soll = d.pegel, d.zielpegel() if self.im_takt else 1.0
            d.pegel = v1 = max(v0 - .02, min(v0 + .02, soll)) if d.an and d.pos else soll
            if not d.an:
                continue
            if not d.pos:
                v0 = v1
            teil = d.pcm[d.pos:d.pos + 2 * BLOCK]
            d.pos += len(teil)
            if len(teil) < 2 * BLOCK:
                d.an = False
                teil.extend([0] * (2 * BLOCK - len(teil)))
            # gleichbleibende Gesamtleistung
            a, b = (((1 - r) if i == 0 else r) ** .5 for r in (r0, r1))
            if self.fahrt and self.tausch:   # zur Hälfte wechselt der Bass, nie beide zugleich
                teil = self._bass(d, teil, *(max(0.0, min(1.0, .5 + 10 * ((1 - r if i == 0 else r) - .5))) for r in (r0, r1)))
            a, b = a * v0, b * v1
            if a or b:
                teile.append((teil, a, b))
        if self.fahrt and self.regler == self.fahrt[0]:
            self.decks[1 - int(self.fahrt[0])].an = False
            self.fahrt, self.tausch = None, False
        if self.piep:
            ton = array.array('h', bytes(4 * BLOCK))
            for n in range(min(self.piep, BLOCK)):
                ton[2 * n] = ton[2 * n + 1] = 5000 if (n // 25) % 2 else -5000     # 882 Hz
            teile.append((ton, 1, 1))
            self.piep = max(0, self.piep - BLOCK)
        p = mischen(teile)
        if sys.byteorder == 'big':
            p.byteswap()
        return p.tobytes()

    def _takt(self):
        start = time.monotonic()
        while self.laeuft:
            with self.sperre:
                self.bloecke[self.nr] = self._block()
                self.bloecke.pop(self.nr - 400, None)      # 20 s Vorrat
                self.nr += 1
                self.sperre.notify_all()
            rest = start + self.nr * BLOCK / RATE - time.monotonic()
            if -2 < rest < -self.spaet:
                self.spaet = -rest
            if rest > 0:
                time.sleep(rest)
            elif rest < -2:          # Rechner hat geschlafen: nicht aufholen
                start = time.monotonic() - self.nr * BLOCK / RATE

    def holen(self, nr):
        with self.sperre:
            while nr >= self.nr and self.laeuft:
                self.sperre.wait(1)
            if nr not in self.bloecke:       # Zuhörer kam nicht mit
                nr = self.nr - 1
            return nr, self.bloecke[nr]


def dekodieren(pfad):
    fd, ziel = tempfile.mkstemp(suffix='.wav')
    os.close(fd)
    try:
        if shutil.which('afconvert'):
            cmd = ['afconvert', '-f', 'WAVE', '-d', f'LEI16@{RATE}', '-c', '2', pfad, ziel]
        elif shutil.which('ffmpeg'):
            cmd = ['ffmpeg', '-v', 'error', '-y', '-i', pfad, '-vn', '-ac', '2', '-ar', str(RATE), '-c:a', 'pcm_s16le', ziel]
        else:
            raise ValueError('Weder afconvert noch ffmpeg gefunden')
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
        if r.returncode:
            raise ValueError('Titel nicht lesbar: ' + (r.stderr or r.stdout).strip()[-160:])
        daten = open(ziel, 'rb').read()
    finally:
        os.unlink(ziel)
    p = 12                           # RIFF-Teile bis „data“ überspringen
    while p + 8 <= len(daten):
        art, n = daten[p:p + 4], struct.unpack('<I', daten[p + 4:p + 8])[0]
        if art == b'data':
            roh = daten[p + 8:p + 8 + n]
            a = array.array('h')
            a.frombytes(roh[:len(roh) // 4 * 4])
            if sys.byteorder == 'big':
                a.byteswap()
            return a
        p += 8 + n + (n & 1)
    raise ValueError('Titel enthält keinen Ton')


# ---------- Sonos ----------
PFAD = {AVT: '/MediaRenderer/AVTransport/Control', RC: '/MediaRenderer/RenderingControl/Control',
        ZGT: '/ZoneGroupTopology/Control'}


def soap(box, dienst, aktion, **werte):
    if dienst != ZGT:
        werte = {'InstanceID': 0, **werte}
    urn = f'urn:schemas-upnp-org:service:{dienst}:1'
    innen = ''.join(f'<{k}>{html.escape(str(v))}</{k}>' for k, v in werte.items())
    body = ('<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
            's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
            f'<u:{aktion} xmlns:u="{urn}">{innen}</u:{aktion}></s:Body></s:Envelope>')
    req = urllib.request.Request(f'http://{box}{PFAD[dienst]}', body.encode(),
                                 {'Content-Type': 'text/xml; charset="utf-8"', 'SOAPACTION': f'"{urn}#{aktion}"'})
    offen = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with offen.open(req, timeout=6) as r:
            baum = ET.fromstring(r.read())
    except urllib.error.HTTPError as e:
        m = re.search(rb'<errorCode>(\d+)', e.read())
        raise RuntimeError(f'Sonos lehnt {aktion} ab (Fehler {m.group(1).decode() if m else e.code})')
    except OSError as e:
        raise RuntimeError(f'Lautsprecher {box} nicht erreichbar ({e})')
    antwort = baum.find('.//{%s}%sResponse' % (urn, aktion))
    return {k.tag: k.text or '' for k in (antwort if antwort is not None else [])}


def netze():
    """Eigene IPv4-Adressen in privaten Netzen, ohne VPN-Tunnel (utun, ppp)."""
    aus = []
    try:
        text = subprocess.run(['ifconfig'], capture_output=True, text=True, timeout=5).stdout
        for teil in re.split(r'\n(?=\S)', text):
            if teil.startswith(('utun', 'ppp', 'ipsec', 'lo', 'bridge', 'vmnet')):
                continue
            aus += re.findall(r'\binet (\d+\.\d+\.\d+\.\d+)', teil)
    except (OSError, subprocess.SubprocessError):
        pass
    if not aus:
        try:
            aus = [eigene_ip('192.0.2.1')]
        except OSError:
            pass
    return [a for a in aus if re.match(r'(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.', a)]


def rundruf(ip):
    """Übliche Sonos-Suche (SSDP) über eine bestimmte Netzwerkkarte."""
    msg = ('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\n'
           'ST: urn:schemas-upnp-org:device:ZonePlayer:1\r\n\r\n').encode()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        s.settimeout(1.5)
        try:
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(ip))
            for _ in range(2):
                s.sendto(msg, ('239.255.255.250', 1900))
                try:
                    while True:
                        daten, (von, _p) = s.recvfrom(4096)
                        if b'sonos' in daten.lower():
                            return von
                except socket.timeout:
                    pass
        except OSError:
            pass
    return None


def anklopfen(ip, port=1400):
    with socket.socket() as s:
        s.settimeout(1.5)
        return s.connect_ex((ip, port))


def suchen():
    """Findet einen beliebigen Lautsprecher: erst per Rundruf, dann Adresse für Adresse."""
    eigene = netze()
    print('Dieser Mac im Netz:', ', '.join(eigene) or 'keine Heimnetz-Adresse gefunden', flush=True)
    for ip in eigene:
        von = rundruf(ip)
        if von:
            return von + ':1400'
    fehler = {}
    for ip in eigene:
        netz = ip.rsplit('.', 1)[0] + '.'
        print(f'Rundruf ohne Antwort, frage {netz}1 bis {netz}254 einzeln ab …', flush=True)
        ziele = [f'{netz}{n}' for n in range(1, 255) if f'{netz}{n}' != ip]
        with ThreadPoolExecutor(64) as pool:
            for ziel, code in zip(ziele, pool.map(anklopfen, ziele)):
                if code == 0:
                    try:
                        raeume(ziel + ':1400')
                        return ziel + ':1400'
                    except Exception:
                        pass
                fehler[code] = fehler.get(code, 0) + 1
    if fehler:
        print('Antworten:', ', '.join(f'{n}x {os.strerror(c) if c else "kein Sonos"}' for c, n in fehler.items()))
    return None


def raeume(box):
    """Alle sichtbaren Räume: {id: name, ip, chef (id des Gruppenleiters)}"""
    baum = ET.fromstring(soap(box, ZGT, 'GetZoneGroupState')['ZoneGroupState'])
    aus = {}
    for g in baum.iter('ZoneGroup'):
        for m in g.findall('ZoneGroupMember'):
            if m.get('Invisible') == '1':
                continue
            aus[m.get('UUID')] = dict(name=m.get('ZoneName'), box=urlparse(m.get('Location')).netloc,
                                      chef=g.get('Coordinator'))
    return aus


class Ausgabe:
    """Übernimmt Räume für den Test und stellt danach den alten Zustand her."""
    def __init__(self):
        self.sperre = threading.RLock()
        self.raeume, self.merk, self.chef, self.fehler = {}, {}, None, ''
        self.start, self.aussetzer, self.zustand, self.url = 0, 0, '', ''
        self.variante, self.status, self.seit_versuch = 0, '', 0
        self.anfragen = lambda: 0    # Abrufe durch Lautsprecher, von App gesetzt
        self.alt, self.dauerfehler = 0, ''

    def verbinden(self, ids, url):
        with self.sperre:
            if self.merk:
                raise ValueError('Der Test läuft schon')
            irgendeine = next(iter(self.raeume.values()))['box']
            self.raeume = raeume(irgendeine)
            ids = [i for i in ids if i in self.raeume]
            if not ids:
                raise ValueError('Bitte mindestens einen Raum auswählen')
            for i in ids:
                r = self.raeume[i]
                gruppe = [x for x in self.raeume.values() if x['chef'] == r['chef']]
                if r['chef'] != i or len(gruppe) > 1:
                    raise ValueError(f"{r['name']} ist gerade mit anderen Räumen gruppiert. Bitte in der Sonos-App trennen.")
                if soap(r['box'], AVT, 'GetTransportInfo')['CurrentTransportState'] in ('PLAYING', 'TRANSITIONING'):
                    raise ValueError(f"In {r['name']} läuft gerade etwas. Bitte erst dort stoppen.")
            for i in ids:
                r = self.raeume[i]
                m = soap(r['box'], AVT, 'GetMediaInfo')
                p = soap(r['box'], AVT, 'GetPositionInfo')
                laut = soap(r['box'], RC, 'GetVolume', Channel='Master')['CurrentVolume']
                self.merk[i] = dict(uri=m.get('CurrentURI', ''), meta=m.get('CurrentURIMetaData', ''),
                                    titel=p.get('Track', '0'), zeit=p.get('RelTime', ''), laut=int(laut))
            try:
                self.chef, self.basis, self.url = ids[0], url, url
                for i in ids:
                    soap(self.raeume[i]['box'], RC, 'SetVolume', Channel='Master', DesiredVolume=START_LAUT)
                box = self.raeume[self.chef]['box']
                for i in ids[1:]:
                    soap(self.raeume[i]['box'], AVT, 'SetAVTransportURI',
                         CurrentURI='x-rincon:' + self.chef, CurrentURIMetaData='')
                self.alt, self.dauerfehler = self.anfragen(), ''
                self._abspielen(box, 0)
                self.start, self.aussetzer, self.fehler = time.time(), 0, ''
            except Exception:
                self.trennen(alles=True)
                raise

    def _abspielen(self, box, variante):
        # Nicht jede Firmware nimmt jede Beschreibung des Stroms an
        self.variante, self.seit_versuch = variante, time.time()
        self.url = self.basis + ('' if variante < 2 else '?offen=1')
        soap(box, AVT, 'SetAVTransportURI', CurrentURI=self.url,
             CurrentURIMetaData='' if variante == 1 else meta(self.url))
        soap(box, AVT, 'Play', Speed=1)

    def _unser(self, i):
        """Spielt der Raum noch den Test? Sonst (z. B. Alarmanlage) nichts mehr anfassen."""
        uri = soap(self.raeume[i]['box'], AVT, 'GetMediaInfo').get('CurrentURI', '')
        return uri == (self.url if i == self.chef else 'x-rincon:' + self.chef)

    def trennen(self, alles=False):
        with self.sperre:
            probleme = []
            if not alles:
                try:
                    if self.merk and not self._unser(self.chef):
                        # Alarmanlage o. Ä. hat die Gruppe übernommen: auch nicht trennen,
                        # sonst verstummt sie im zweiten Raum.
                        self.merk = {}
                    for i in list(self.merk):
                        if not self._unser(i):
                            del self.merk[i]
                except Exception as e:
                    probleme.append(str(e))
            def tun(*a, **k):
                try:
                    return soap(*a, **k)
                except Exception as e:
                    probleme.append(str(e))
            if self.chef in self.merk:
                try:
                    soap(self.raeume[self.chef]['box'], AVT, 'Stop')
                except Exception:
                    pass             # stand schon
            for i in list(self.merk):
                if i != self.chef:
                    tun(self.raeume[i]['box'], AVT, 'BecomeCoordinatorOfStandaloneGroup')
            for i, m in self.merk.items():
                box = self.raeume[i]['box']
                tun(box, RC, 'SetVolume', Channel='Master', DesiredVolume=m['laut'])
                if m['uri'].startswith('x-rincon:'):
                    continue
                try:
                    soap(box, AVT, 'SetAVTransportURI', CurrentURI=m['uri'], CurrentURIMetaData=m['meta'])
                except Exception as e:
                    if m['uri']:
                        probleme.append(str(e))
                    continue
                if m['uri'].startswith('x-rincon-queue:') and m['titel'].isdigit() and int(m['titel']) > 0:
                    try:
                        soap(box, AVT, 'Seek', Unit='TRACK_NR', Target=m['titel'])
                        if re.fullmatch(r'\d+:\d\d:\d\d', m['zeit']):
                            soap(box, AVT, 'Seek', Unit='REL_TIME', Target=m['zeit'])
                    except Exception:
                        pass         # nur die Stelle im alten Titel geht verloren
            self.merk, self.chef, self.zustand, self.start = {}, None, '', 0
            self.fehler = ' · '.join(probleme)

    def laut(self, i, wert):
        with self.sperre:
            if i in self.merk:
                soap(self.raeume[i]['box'], RC, 'SetVolume', Channel='Master',
                     DesiredVolume=max(0, min(MAX_LAUT, int(wert))))

    def beobachten(self):
        lief = False
        while True:
            time.sleep(1)
            with self.sperre:
                if not self.merk:
                    lief = False
                    continue
                box = self.raeume[self.chef]['box']
                try:
                    t = soap(box, AVT, 'GetTransportInfo')
                    z, self.status = t['CurrentTransportState'], t.get('CurrentTransportStatus', '')
                    if not self._unser(self.chef):
                        self.trennen()
                        self.fehler = 'Etwas anderes spielt jetzt auf den Lautsprechern. Der Test ist beendet, Gruppe und Lautstärke blieben unverändert.'
                        continue
                    self.fehler = '' if z == 'PLAYING' else self.dauerfehler
                except Exception as e:
                    self.fehler = str(e)
                    continue
                if lief and z != 'PLAYING' and self.zustand == 'PLAYING':
                    self.aussetzer += 1
                lief = lief or z == 'PLAYING'
                self.zustand = z
                if lief or time.time() - self.seit_versuch < 6 or z == 'TRANSITIONING':
                    continue
                print(f'Variante {self.variante + 1}: {z} {self.status}, Abrufe {self.anfragen() - self.alt}', flush=True)
                if self.variante < 2:
                    try:
                        self._abspielen(box, self.variante + 1)
                    except Exception as e:
                        self.fehler = str(e)
                elif self.anfragen() == self.alt:
                    self.seit_versuch = time.time() + 3600   # nur einmal melden
                    self.fehler = 'Die Lautsprecher holen den Ton nicht von diesem Mac ab. ' + firewall()
                    self.dauerfehler = self.fehler
                else:
                    self.seit_versuch = time.time() + 3600
                    self.dauerfehler = self.fehler = f'Die Lautsprecher holen den Strom ab, spielen ihn aber nicht ({z}, {self.status}).'


def firewall():
    """Liest nur den Zustand der macOS-Firewall und sagt, was zu tun ist."""
    fw = '/usr/libexec/ApplicationFirewall/socketfilterfw'
    if not os.path.exists(fw):
        return ''
    def frage(*a):
        try:
            return subprocess.run([fw, *a], capture_output=True, text=True, timeout=5).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            return ''
    prog = os.path.realpath(sys.executable)
    an, block, app = frage('--getglobalstate'), frage('--getblockall'), frage('--getappblocked', prog)
    print('Firewall:', ' | '.join((an, block, app, prog)), flush=True)
    if 'disabled' in an.lower() or 'State = 0' in an:
        return 'Die macOS-Firewall ist aus, daran liegt es nicht. Bitte die Terminal-Ausgabe an Claude schicken.'
    return (f'Vermutlich blockiert die macOS-Firewall „{os.path.basename(prog)}“. Bitte unter Systemeinstellungen, Netzwerk, '
            'Firewall, Optionen für dieses Programm eingehende Verbindungen erlauben und den Test neu starten.')


def meta(url):
    return ('<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" '
            'xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/"><item id="1" parentID="0" restricted="1">'
            '<dc:title>Durchklang-Test</dc:title><upnp:class>object.item.audioItem.musicTrack</upnp:class>'
            f'<res protocolInfo="http-get:*:audio/wav:*">{html.escape(url)}</res></item></DIDL-Lite>')


def wav_kopf():
    n = 0x7fffff00                   # rund 3,4 Stunden, danach endet der Strom
    return (b'RIFF' + struct.pack('<I', n + 36) + b'WAVEfmt ' +
            struct.pack('<IHHIIHH', 16, 1, 2, RATE, RATE * 4, 4, 16) + b'data' + struct.pack('<I', n)), n


# ---------- Webseite und Strom ----------
class Anfrage(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    app = None

    def log_message(self, *a):
        pass

    def _lokal(self):
        host = (self.headers.get('Host') or '').split(':')[0]
        return self.client_address[0] == '127.0.0.1' and host in ('127.0.0.1', 'localhost')

    def _antwort(self, daten, status=200, art='application/json'):
        roh = daten if isinstance(daten, bytes) else json.dumps(daten).encode()
        self.send_response(status)
        self.send_header('Content-Type', art + '; charset=utf-8')
        self.send_header('Content-Length', str(len(roh)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(roh)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == self.app.strompfad:
            print(f'Abruf von {self.client_address[0]}: {self.command}', self.headers.get('User-Agent', ''), flush=True)
            if self.client_address[0] != '127.0.0.1' or self.app.probe:
                self.app.anfragen += 1
            return self._strom('offen' in u.query)
        if u.path == '/hallo':           # Erreichbarkeit vom Handy aus prüfen
            print(f'Hallo von {self.client_address[0]}', flush=True)
            return self._antwort('Das MacBook ist erreichbar.'.encode(), art='text/plain')
        if not self._lokal():
            return self._antwort({'fehler': 'nur auf diesem Rechner'}, 403)
        if u.path == '/':
            return self._antwort(SEITE.encode(), art='text/html')
        if u.path == '/stand':
            return self._antwort(self.app.stand())
        if u.path == '/ordner':
            return self._antwort(self.app.ordner(parse_qs(u.query).get('p', [''])[0]))
        self._antwort({'fehler': 'unbekannt'}, 404)

    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0)
        roh = self.rfile.read(n) if n < 100000 else b''
        # Eigener Kopf: fremde Webseiten können ihn nicht ohne Erlaubnis setzen
        if not self._lokal() or self.headers.get('X-Durchklang') != '1':
            return self._antwort({'fehler': 'nur auf diesem Rechner'}, 403)
        try:
            self.app.befehl(urlparse(self.path).path[1:], json.loads(roh or b'{}'))
            self._antwort(self.app.stand())
        except Exception as e:
            self._antwort({'fehler': str(e)}, 400)

    def _strom(self, offen=False):
        kopf, n = wav_kopf()
        self.send_response(200)
        self.send_header('Content-Type', 'audio/wav')
        if not offen:
            self.send_header('Content-Length', str(n + len(kopf)))
        self.send_header('Accept-Ranges', 'none')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.close_connection = True
        if self.command == 'HEAD':
            return
        m, a = self.app.mischer, self.app
        # Vorrat sofort mitschicken: so lange dürfen WLAN und Mac stocken
        nr = max(0, m.nr - int(a.puffer * RATE / BLOCK), m.nr - 390)
        a.hoerer += 1
        a.stroeme += 1
        try:
            self.connection.settimeout(20)
            self.wfile.write(kopf)
            gesendet = 0
            while gesendet < n and m.laeuft:
                nr, block = m.holen(nr)
                block = block[:n - gesendet]
                t = time.monotonic()
                self.wfile.write(block)
                t = time.monotonic() - t
                if t > a.stau:
                    a.stau = t
                if t > 1 and gesendet > 4 * RATE * (a.puffer + 5):
                    print(f'{time.strftime("%H:%M:%S")} Übertragung stockte {t:.1f} s', flush=True)
                gesendet += len(block)
                nr += 1
        except OSError:
            pass
        finally:
            a.hoerer -= 1


class App:
    def __init__(self, wurzel, eigene_ip, port):
        self.wurzel = os.path.realpath(wurzel)
        self.mischer, self.aus = Mischer(), Ausgabe()
        self.strompfad = '/' + secrets.token_urlsafe(9) + '.wav'
        self.url = f'http://{eigene_ip}:{port}{self.strompfad}'
        self.hoerer = self.stroeme = 0
        self.puffer, self.stau = 3.0, 0.0     # Sekunden
        self.piep_zeit, self.gemessen = 0, []
        self.anfragen, self.probe = 0, eigene_ip == '127.0.0.1'
        self.aus.anfragen = lambda: self.anfragen

    def _pfad(self, rel):
        p = os.path.realpath(os.path.join(self.wurzel, rel))
        if p != self.wurzel and not p.startswith(self.wurzel + os.sep):
            raise ValueError('Außerhalb des Musikordners')
        return p

    def ordner(self, rel):
        try:
            p = self._pfad(rel)
            e = sorted((x for x in os.scandir(p) if not x.name.startswith(('.', '@'))), key=lambda x: x.name.lower())
            return dict(p='' if p == self.wurzel else os.path.relpath(p, self.wurzel),
                        ordner=[x.name for x in e if x.is_dir()],
                        titel=[x.name for x in e if x.name.lower().endswith(FORMATE)])
        except (OSError, ValueError) as e:
            return dict(p='', ordner=[], titel=[], fehler=str(e))

    def befehl(self, was, d):
        m, a = self.mischer, self.aus
        if was == 'laden':
            m.laden(int(d['deck']), self._pfad(d['titel']))
        elif was == 'start':
            m.start(int(d['deck']))
        elif was == 'springen':
            m.springen(int(d['deck']), float(d['sek']))
        elif was == 'art':
            with m.sperre:
                m.abbrechen()
                m.im_takt, m.hinweis = bool(d['im_takt']), ''
        elif was == 'uebergang':
            m.uebergang(min(60, float(d['sek'])))
        elif was == 'regler':
            with m.sperre:
                m.abbrechen()
                m.fahrt, m.tausch, m.regler = None, False, max(0.0, min(1.0, float(d['wert'])))
        elif was == 'verbinden':
            self.puffer = max(0.0, min(8.0, float(d.get('puffer', 3))))
            self.stau = m.spaet = 0.0
            a.verbinden(list(d['raeume']), self.url)
        elif was == 'trennen':
            a.trennen()
        elif was == 'laut':
            a.laut(d['raum'], d['wert'])
        elif was == 'piep':
            with m.sperre:
                m.piep, self.piep_zeit = RATE // 5, time.monotonic()
        elif was == 'gehoert':
            if self.piep_zeit and time.monotonic() - self.piep_zeit < 20:
                self.gemessen.append(round(time.monotonic() - self.piep_zeit, 2))
                self.piep_zeit = 0
        elif was == 'suchen':
            self.finden(d.get('box'))
        else:
            raise ValueError('Unbekannter Befehl')

    def finden(self, box=None):
        if self.aus.merk:
            return
        box = box or suchen()
        if not box:
            raise ValueError('Keine Sonos-Lautsprecher gefunden. Ist der Mac im selben WLAN?')
        self.aus.raeume = raeume(box if ':' in box else box + ':1400')

    def stand(self):
        m, a = self.mischer, self.aus
        return dict(
            decks=[dict(name=k.name, an=k.an, laedt=k.laedt, stumm=k.an and not m.hoerbar(i), pos=k.stelle(),
                        dauer=len(k.original) / 2 / RATE, bpm=(round(k.takt0['bpm'], 1) if k.takt0['fest'] >= .2 else 0) if k.takt0 else None, takt=bool(audioop)) for i, k in enumerate(m.decks)],
            regler=m.regler, faehrt=bool(m.fahrt), wartet_takt=bool(m.plan or m.plant), im_takt=m.im_takt, hinweis=m.hinweis, test=bool(a.merk), zustand=a.zustand, aussetzer=a.aussetzer,
            seit=int(time.time() - a.start) if a.start else 0, fehler=a.fehler, hoerer=self.hoerer, stroeme=self.stroeme,
            puffer=self.puffer, stau=round(self.stau, 2), spaet=round(m.spaet, 2), anfragen=self.anfragen, status=a.status, variante=a.variante,
            wartet=bool(self.piep_zeit) and time.monotonic() - self.piep_zeit < 20, gemessen=self.gemessen[-8:],
            raeume=[dict(id=i, name=r['name'], dabei=i in a.merk) for i, r in sorted(a.raeume.items(), key=lambda x: x[1]['name'])])


SEITE = r'''<!DOCTYPE html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sonos-Test</title><style>
*{box-sizing:border-box}body{margin:0;background:#17191f;color:#e6e8ee;font:15px -apple-system,system-ui,sans-serif;padding:22px}main{max-width:1000px;margin:auto}
h1{font-size:21px;margin:0 0 16px}.k{background:#20232c;border-radius:14px;padding:18px;margin-bottom:14px}.z{display:flex;gap:14px;align-items:center;flex-wrap:wrap}.d{display:grid;grid-template-columns:1fr 1fr;gap:14px}
button{font:600 15px inherit;font-family:inherit;border:0;border-radius:9px;background:#363c4c;color:#fff;padding:10px 15px;cursor:pointer}button:disabled{opacity:.4;cursor:default}.p{background:#0a6cff}.r{background:#c43c3c}
.m{color:#a3a9b8}.t{font-weight:700;font-size:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-bottom:8px}input[type=range]{width:100%;accent-color:#62b5ff}select,input[type=number]{font:inherit;background:#12141a;color:#fff;border:1px solid #444b5d;border-radius:8px;padding:8px}
#f{color:#ffb0a0;min-height:20px;margin-bottom:8px}#l{max-height:280px;overflow:auto;margin-top:10px}#l div{display:flex;gap:8px;align-items:center;padding:5px 2px;border-bottom:1px solid #2b2f3a}#l span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#l button{padding:5px 11px}</style>
<main><h1>Sonos-Test: Übergänge</h1><div id="f" role="alert"></div>
<div class="k"><div class="z"><b>1. Räume</b><span id="rs" class="z"></span><label>Puffer <select id="pu"><option value="1">1 s<option value="3" selected>3 s<option value="6">6 s</select></label><button id="vb" class="p">Strom an Sonos starten</button><button id="tr" class="r">Test beenden</button><button id="su">Neu suchen</button></div><p class="m" id="st" style="margin:12px 0 0"></p></div>
<div class="k"><b>2. Titel auflegen</b><div class="m" id="pf" style="margin-top:8px"></div><div id="l"></div></div>
<div class="d"><div class="k" id="d0"></div><div class="k" id="d1"></div></div>
<div class="k"><div class="z"><b>3. Übergang</b><label>Länge <select id="sek"><option>3<option>5<option selected>10<option>20</select> Sekunden</label><label>Art <select id="ar"><option value="1">Im Takt abgestimmt<option value="0">Einfach überblenden</select></label><button id="ue" class="p">Übergang zum anderen Titel</button></div>
<div class="z" style="flex-wrap:nowrap;margin-top:16px"><b>A</b><input type="range" id="rg" aria-label="Überblenden" min="0" max="1" step=".01"><b>B</b></div><p id="hi" class="m" role="status" style="margin:12px 0 0;min-height:20px"></p></div>
<div class="k"><div class="z"><b>4. Verzögerung messen</b><button id="pi">Piep senden</button><button id="ge" class="p">Jetzt gehört!</button><span id="ms" class="m"></span></div></div></main>
<script>
const $=i=>document.getElementById(i);let S={},pf='',zieht=0;
const z=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
async function los(b,d={}){$('f').textContent='';try{const r=await fetch('/'+b,{method:'POST',headers:{'X-Durchklang':'1'},body:JSON.stringify(d)});const j=await r.json();if(j.fehler&&!r.ok)$('f').textContent=j.fehler;else zeig(j)}catch(e){$('f').textContent='Das Testprogramm antwortet nicht mehr.'}}
for(const i of [0,1]){const e=$('d'+i);e.innerHTML=`<div class="m">Plattenspieler ${'AB'[i]}</div><div class="t"></div><input type="range" min="0" step="1" aria-label="Stelle im Titel ${'AB'[i]}"><div class="z" style="margin-top:8px"><button></button><span class="m"></span></div>`;
const r=e.querySelector('input');r.oninput=()=>zieht=1;r.onchange=()=>{zieht=0;los('springen',{deck:i,sek:+r.value})};e.querySelector('button').onclick=()=>los('start',{deck:i})}
let rk='';
function zeig(s){S=s;s.decks.forEach((d,i)=>{const e=$('d'+i),r=e.querySelector('input');e.querySelector('.t').textContent=d.laedt?'wird geladen …':d.name||'noch leer';if(!zieht){r.max=d.dauer||1;r.value=d.pos}const b=e.querySelector('button');b.textContent=d.an?'Pause':'Start';b.disabled=!d.dauer;e.querySelector('span').textContent=z(d.pos)+' / '+z(d.dauer)+(d.dauer?d.bpm?' · '+Math.round(d.bpm)+' Schläge/min':d.bpm===0?' · kein fester Takt':d.takt?' · Takt wird gesucht …':'':'')+(d.stumm?' · stumm, Regler steht auf der anderen Seite':'')});
const k=JSON.stringify([s.raeume,s.test]);if(k!==rk){rk=k;const a=[...document.querySelectorAll('#rs input[type=checkbox]:checked')].map(x=>x.value);$('rs').replaceChildren(...s.raeume.map(r=>{const l=document.createElement('label'),c=document.createElement('input');l.className='z';l.style.gap='6px';c.type='checkbox';c.value=r.id;c.checked=r.dabei||a.includes(r.id);c.disabled=s.test;l.append(c,r.name);if(r.dabei){const v=document.createElement('input');v.type='range';v.min=0;v.max=40;v.value=12;v.style.width='110px';v.setAttribute('aria-label','Lautstärke '+r.name);v.onchange=()=>los('laut',{raum:r.id,wert:+v.value});l.append(v)}return l}))}
$('vb').disabled=s.test||!s.raeume.length;$('tr').disabled=!s.test;$('su').disabled=$('pu').disabled=s.test;$('ue').disabled=s.faehrt||s.wartet_takt;if(document.activeElement!==$('ar'))$('ar').value=s.im_takt?'1':'0';$('hi').textContent=(s.wartet_takt?'Bereitet den Übergang vor … ':'')+s.hinweis;if(document.activeElement!==$('rg')||s.faehrt)$('rg').value=s.regler;
$('st').textContent=s.test?`${s.zustand==='PLAYING'?'Sonos spielt':S.fehler?'Kein Ton':'Sonos lädt den Strom …'} · seit ${z(s.seit)} · Aussetzer: ${s.aussetzer} · Verbindungen: ${s.stroeme} · längste Pause: Mac ${s.spaet.toFixed(1).replace('.',',')} s, WLAN ${s.stau.toFixed(1).replace('.',',')} s`:'Startet leise mit Lautstärke 12. Beim Beenden kommt der alte Stand zurück.';if(s.fehler)$('f').textContent=s.fehler;
$('pi').disabled=s.wartet||!s.test;$('ge').disabled=!s.wartet;const g=s.gemessen;$('ms').textContent=s.wartet?'Drück auf „Jetzt gehört!“, sobald der Piep aus der Box kommt.':g.length?'Gemessen: '+g.map(x=>x.toFixed(1).replace('.',',')+' s').join(', '):''}
async function geh(p){pf=p;$('pf').textContent='Musikordner'+(p?' › '+p.split('/').join(' › '):'')+' …';const o=await(await fetch('/ordner?p='+encodeURIComponent(p))).json();if(pf!==p)return;if(o.fehler){$('f').textContent=o.fehler}$('pf').textContent='Musikordner'+(p?' › '+p.split('/').join(' › '):'');
const zl=(t,...b)=>{const e=document.createElement('div'),s=document.createElement('span');s.textContent=t;e.append(s,...b.map(([n,f])=>{const k=document.createElement('button');k.textContent=n;k.onclick=f;return k}));return e},j=n=>p?p+'/'+n:n;
$('l').replaceChildren(...(p?[zl('Eine Ebene höher',['Zurück',()=>geh(p.split('/').slice(0,-1).join('/'))])]:[]),...o.ordner.map(n=>zl(n,['Öffnen',()=>geh(j(n))])),...o.titel.map(n=>zl(n,['auf A',()=>los('laden',{deck:0,titel:j(n)})],['auf B',()=>los('laden',{deck:1,titel:j(n)})])))}
$('vb').onclick=()=>los('verbinden',{puffer:+$('pu').value,raeume:[...document.querySelectorAll('#rs input[type=checkbox]:checked')].map(x=>x.value)});$('tr').onclick=()=>los('trennen');$('su').onclick=()=>los('suchen');
$('ar').onchange=()=>{los('art',{im_takt:$('ar').value==='1'});$('ar').blur()};$('ue').onclick=()=>los('uebergang',{sek:+$('sek').value});$('rg').oninput=()=>los('regler',{wert:+$('rg').value});$('pi').onclick=()=>los('piep');$('ge').onclick=()=>los('gehoert');
setInterval(async()=>{try{zeig(await(await fetch('/stand')).json())}catch(e){$('f').textContent='Das Testprogramm antwortet nicht mehr.'}},500);geh('');
</script></html>'''


def eigene_ip(ziel):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((ziel, 1400))
        return s.getsockname()[0]
    finally:
        s.close()


def main():
    if sys.argv[1:] == ['--takt']:
        pcm = array.array('h')
        pcm.frombytes(sys.stdin.buffer.read())
        return print(json.dumps(analysieren(pcm)))
    p = argparse.ArgumentParser()
    p.add_argument('ordner', nargs='?', default='/Volumes/Medien/03_MUSIC')
    p.add_argument('--box', help='IP eines Sonos-Lautsprechers, falls die Suche nichts findet')
    p.add_argument('--port', type=int, default=8899)
    p.add_argument('--ohne-browser', action='store_true')
    a = p.parse_args()
    if not os.path.isdir(a.ordner):
        sys.exit(f'Musikordner {a.ordner} nicht gefunden. Ist die QNAP im Finder verbunden?')
    print('Suche Sonos-Lautsprecher …', flush=True)
    box = a.box or suchen()
    if not box:
        sys.exit('Keine Sonos-Lautsprecher gefunden. Bitte die Zeilen oben an Claude schicken.')
    ip = eigene_ip(box.split(':')[0])
    app = App(a.ordner, ip, a.port)
    Anfrage.app = app
    try:
        app.finden(box)
        server = ThreadingHTTPServer(('', a.port), Anfrage)
    except RuntimeError as e:
        sys.exit(str(e))
    except OSError as e:
        sys.exit(f'Port {a.port} ist belegt. Läuft das Testprogramm schon? ({e})')
    server.daemon_threads = True
    app.mischer.starten()
    threading.Thread(target=app.aus.beobachten, daemon=True).start()
    wach = subprocess.Popen(['caffeinate', '-i', '-w', str(os.getpid())]) if shutil.which('caffeinate') else None
    print('Gefunden:', ', '.join(sorted(r['name'] for r in app.aus.raeume.values())))
    print(f'Lautsprecher holen den Ton von {ip}:{a.port}. ' + firewall())
    print(f'Probe am iPhone im WLAN: http://{ip}:{a.port}/hallo')
    print(f'Bedienung: http://127.0.0.1:{a.port}   Beenden mit Ctrl+C', flush=True)
    if not a.ohne_browser:
        webbrowser.open(f'http://127.0.0.1:{a.port}')
    import signal
    def ende(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, ende)
    signal.signal(signal.SIGHUP, ende)       # Terminalfenster geschlossen
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if app.aus.merk:
            app.aus.trennen()
            print('Lautsprecher zurückgestellt.' if not app.aus.fehler else 'Beim Zurückstellen: ' + app.aus.fehler)
        app.mischer.laeuft = False
        if wach:
            wach.terminate()


if __name__ == '__main__':
    main()
