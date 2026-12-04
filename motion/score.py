#!/usr/bin/env python3
"""
AGORAND explainer -- original procedural score + sound design.

    python3 motion/score.py      ->  writes motion/score.wav

48 kHz / 16-bit / stereo PCM, exactly 50.0 s (2,400,000 frames), peak <= -1 dBFS.
Pure numpy synthesis (no samples, no scipy). Deterministic (fixed RNG seed).

Key: D minor (F major colour).  Tempo: 120 BPM (beat 0.5 s, bar 2.0 s).
Cue sheet: motion/SPEC.md ("Audio cue" column). All times below are absolute seconds.
"""
import os
import time
import wave

import numpy as np

SR = 48000
DUR = 50.0
N = int(round(SR * DUR))          # 2,400,000
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "score.wav")
TWO_PI = 2.0 * np.pi
rng = np.random.default_rng(20261204)
T0 = time.time()


# --------------------------------------------------------------------------- utils
def S(t):
    return int(round(t * SR))


def mtof(m):
    return 440.0 * 2.0 ** ((np.asarray(m, dtype=float) - 69.0) / 12.0)


def tvec(dur):
    return np.arange(int(round(dur * SR))) / SR


def dbg(x):
    return 10.0 ** (x / 20.0)


def smoothstep(u):
    u = np.clip(u, 0.0, 1.0)
    return u * u * (3 - 2 * u)


def fade_edges(x, fin=0.002, fout=0.005):
    n = x.shape[-1]
    a, b = min(n, S(fin)), min(n, S(fout))
    if a > 0:
        x[..., :a] *= np.linspace(0, 1, a)
    if b > 0:
        x[..., n - b:] *= np.linspace(1, 0, b)
    return x


def next_fast(n):
    m = n
    while True:
        k = m
        for p in (2, 3, 5):
            while k % p == 0:
                k //= p
        if k == 1:
            return m
        m += 1


# --------------------------------------------------------------------------- filters
def H_lp(f, fc, order=2):
    return 1.0 / np.sqrt(1.0 + (f / fc) ** (2 * order))


def H_hp(f, fc, order=2):
    r = f / fc
    return r ** order / np.sqrt(1.0 + r ** (2 * order))


def H_bp(f, fc, q):
    ff = np.maximum(f, 1e-3)
    return 1.0 / np.sqrt(1.0 + (q * (ff / fc - fc / ff)) ** 2)


def H_bell(f, fc, gain_db, oct_bw):
    ff = np.maximum(f, 1e-3)
    w = np.exp(-0.5 * (np.log2(ff / fc) / (oct_bw / 2.0)) ** 2)
    return 1.0 + (dbg(gain_db) - 1.0) * w


def fft_filter(x, hfn):
    """Static zero-phase filter (whole signal in one FFT, padded against wrap)."""
    n = x.shape[-1]
    nfft = next_fast(n + 8192)
    X = np.fft.rfft(x, nfft, axis=-1)
    f = np.fft.rfftfreq(nfft, 1.0 / SR)
    return np.fft.irfft(X * hfn(f), nfft, axis=-1)[..., :n]


def stft_filter(x, rfn, L=2048, chunk=384):
    """Time-varying zero-phase filter. x: 1-D. rfn(f[1,B], tc[F,1]) -> gain[F,B].
    Hann frames at 50 % overlap, zero-padded 2x FFT, overlap-add (blockwise, vectorised)."""
    n = len(x)
    hop = L // 2
    O = L
    F = int(np.ceil((O + n) / hop)) + 1
    xp = np.zeros((F - 1) * hop + L)
    xp[O:O + n] = x
    win = 0.5 - 0.5 * np.cos(TWO_PI * np.arange(L) / L)      # periodic Hann: sums to 1 at hop L/2
    frames = np.lib.stride_tricks.sliding_window_view(xp, L)[::hop]
    f = np.fft.rfftfreq(2 * L, 1.0 / SR)[None, :]
    out_blocks = np.zeros((F + 3, hop))
    for c0 in range(0, F, chunk):
        c1 = min(F, c0 + chunk)
        buf = np.zeros((c1 - c0, 2 * L))
        buf[:, L // 2:L // 2 + L] = frames[c0:c1] * win
        tc = ((np.arange(c0, c1) * hop + L / 2 - O) / SR)[:, None]
        Y = np.fft.irfft(np.fft.rfft(buf, axis=1) * rfn(f, tc), 2 * L, axis=1)
        Y = Y.reshape(c1 - c0, 4, hop)
        for k in range(4):
            out_blocks[c0 + k:c1 + k] += Y[:, k]
    out = out_blocks.ravel()
    return out[L // 2 + O:L // 2 + O + n]


# --------------------------------------------------------------------------- reverb / delay
def comb_fb(x, D, g):
    """y[n] = x[n] + g*y[n-D], computed block-wise (block = D)."""
    y = x.copy()
    n = len(y)
    for s in range(D, n, D):
        e = min(s + D, n)
        y[s:e] += g * y[s - D:e - D]
    return y


def allpass(x, D, g):
    """Schroeder allpass y[n] = -g x[n] + x[n-D] + g y[n-D], block-wise."""
    y = -g * x
    y[D:] += x[:-D]
    n = len(y)
    for s in range(D, n, D):
        e = min(s + D, n)
        y[s:e] += g * y[s - D:e - D]
    return y


COMBS = [1215, 1293, 1390, 1476, 1548, 1623, 1695, 1760]
APS = [605, 480, 371, 245]


def reverb(st, rt_lo=2.6, rt_hi=1.3, predelay=0.022, xover=2200.0):
    """Stereo Schroeder/Freeverb-style reverb. Two-band combs give HF damping."""
    out = np.zeros_like(st)
    pd = S(predelay)
    for ch in range(2):
        x = st[ch]
        x = fft_filter(x, lambda f: H_hp(f, 160.0) * H_lp(f, 7000.0))
        lo = fft_filter(x, lambda f: H_lp(f, xover, 2))
        hi = x - lo
        acc = np.zeros(len(x))
        spread = 0 if ch == 0 else 27
        for D0 in COMBS:
            D = D0 + spread
            for band, rt in ((lo, rt_lo), (hi, rt_hi)):
                g = 10.0 ** (-3.0 * D / (rt * SR))
                acc += comb_fb(band, D, g)
        acc /= len(COMBS)
        for D0 in APS:
            acc = allpass(acc, D0 + spread, 0.5)
        y = np.zeros(len(x))
        y[pd:] = acc[:len(x) - pd]
        out[ch] = y
    return out


def pingpong(st, D, fb):
    """Ping-pong feedback delay (odd echoes left, even echoes right)."""
    x = st.mean(axis=0)
    n = len(x)
    dl = np.zeros(n)
    dl[D:] = x[:n - D]
    dr = np.zeros(n)
    dr[2 * D:] = x[:n - 2 * D] * fb
    L = comb_fb(dl, 2 * D, fb * fb)
    R = comb_fb(dr, 2 * D, fb * fb)
    y = np.vstack([L, R])
    return fft_filter(y, lambda f: H_lp(f, 4500.0) * H_hp(f, 300.0))


# --------------------------------------------------------------------------- buses
def bus():
    return np.zeros((2, N))


PAD, BASS, SUB, DRUMS, ARP, SFX, REV, DLY = (bus() for _ in range(8))


def place(b, sig, t, gain=1.0, pan=0.0):
    """Add mono (1-D) or stereo (2,n) sig into bus b at absolute time t. pan: -1..1 (or array)."""
    if sig.ndim == 1:
        pl = np.clip(1.0 - np.asarray(pan), 0.0, 1.0)
        pr = np.clip(1.0 + np.asarray(pan), 0.0, 1.0)
        sig = np.vstack([sig * pl, sig * pr])
    i0 = S(t)
    n = sig.shape[1]
    a, b0 = max(0, -i0), 0
    s0 = max(0, i0)
    e = min(N, i0 + n)
    if e <= s0:
        return
    b[:, s0:e] += gain * sig[:, a:a + (e - s0)]


SFX_GAIN = 3.0   # sound-design layer sits clearly on top of the music


def fx(sig, t, gain=1.0, pan=0.0, rev=0.0, dly=0.0, b=None):
    if b is None:
        gain = gain * SFX_GAIN
    place(SFX if b is None else b, sig, t, gain, pan)
    if rev:
        place(REV, sig, t, gain * rev, pan)
    if dly:
        place(DLY, sig, t, gain * dly, pan)


# --------------------------------------------------------------------------- oscillators / voices
def polyblep_saw(freq, n, phase0):
    dt = freq / SR
    ph = (phase0 + dt * np.arange(n)) % 1.0
    s = 2.0 * ph - 1.0
    m = ph < dt
    x = ph[m] / dt
    s[m] -= x + x - x * x - 1.0
    m = ph > 1.0 - dt
    x = (ph[m] - 1.0) / dt
    s[m] -= x * x + x + x + 1.0
    return s


def supersaw(notes, dur, voices=6, cents=15.0, width=0.85, attack=0.08, release=0.45):
    n = int(round((dur + release) * SR))
    out = np.zeros((2, n))
    for j, m in enumerate(notes):
        f0 = float(mtof(m))
        side = 1 if j % 2 == 0 else -1
        for v in range(voices):
            u = v / (voices - 1) * 2 - 1
            det = u * cents + rng.uniform(-2.5, 2.5)
            s = polyblep_saw(f0 * 2 ** (det / 1200.0), n, rng.random())
            pan = u * width * side
            out[0] += s * min(1.0, 1.0 - pan)
            out[1] += s * min(1.0, 1.0 + pan)
    t = np.arange(n) / SR
    env = smoothstep(t / max(attack, 1e-4))
    rel = np.clip((t - dur) / release, 0, 1)
    env *= np.cos(rel * np.pi / 2) ** 2
    return out * env / np.sqrt(voices * len(notes))


def pluck(m, dur, d0=5.0, dk=20.0, maxf=6000.0, attack=0.002):
    """Additive plucked tone: higher harmonics decay faster (natural, band-limited)."""
    f = float(mtof(m))
    K = max(1, int(maxf / f))
    t = tvec(dur)
    k = np.arange(1, K + 1)[:, None]
    rates = d0 + dk * (k * f / 1000.0)
    sig = ((1.0 / k) * np.sin(TWO_PI * f * k * t) * np.exp(-rates * t)).sum(axis=0)
    sig *= np.clip(t / attack, 0, 1)
    return fade_edges(sig, 0, 0.01) * 0.5


def bell(f, dur, decay=1.0):
    t = tvec(dur)
    parts = [(1.0, 1.0, 1.0), (2.76, 0.35, 0.55), (5.40, 0.16, 0.32), (8.93, 0.07, 0.2)]
    s = np.zeros(len(t))
    for r, a, d in parts:
        if f * r < 9000:
            s += a * np.sin(TWO_PI * f * r * t) * np.exp(-t / (decay * d))
    s *= np.clip(t / 0.002, 0, 1)
    return fade_edges(s, 0, 0.02)


def sweep_sine(f_fn, dur):
    t = tvec(dur)
    ph = TWO_PI * np.cumsum(f_fn(t)) / SR
    return t, np.sin(ph)


# --------------------------------------------------------------------------- drums
def make_kick(f0=150.0, f1=46.0, tau_p=0.034, decay=0.30, click=0.35):
    t, body = sweep_sine(lambda t: f1 + (f0 - f1) * np.exp(-t / tau_p), 0.6)
    env = np.exp(-t / decay) * np.clip(t / 0.0015, 0, 1)
    body *= env
    c = rng.standard_normal(len(t)) * np.exp(-t / 0.0025)
    c = fft_filter(c, lambda f: H_lp(f, 4500.0) * H_hp(f, 300.0)) * click
    k = np.tanh(1.6 * (body + c)) / np.tanh(1.6)
    return fade_edges(k, 0, 0.03)


def make_clap():
    t = tvec(0.45)
    n = rng.standard_normal(len(t))
    env = np.zeros(len(t))
    for d in (0.0, 0.009, 0.018):
        tt = np.clip(t - d, 0, None)
        env += (t >= d) * np.exp(-tt / 0.0035) * 0.8
    tt = np.clip(t - 0.027, 0, None)
    env += (t >= 0.027) * np.exp(-tt / 0.11)
    c = fft_filter(n * env, lambda f: H_bp(f, 1350.0, 1.1) * H_lp(f, 6000.0))
    body = np.sin(TWO_PI * 190 * t) * np.exp(-t / 0.04) * 0.25
    c = c / np.max(np.abs(c)) + body
    return fade_edges(c, 0.0005, 0.02)


def make_hat(decay=0.032, dur=0.14):
    t = tvec(dur)
    n = rng.standard_normal(len(t))
    h = fft_filter(n, lambda f: H_hp(f, 7500.0, 3) * H_lp(f, 15000.0)) * np.exp(-t / decay)
    h /= np.max(np.abs(h))
    return fade_edges(h, 0.0005, 0.01)


def make_shaker():
    t = tvec(0.09)
    n = rng.standard_normal(len(t))
    env = smoothstep(t / 0.008) * np.exp(-np.clip(t - 0.008, 0, None) / 0.03)
    h = fft_filter(n * env, lambda f: H_bp(f, 7000.0, 1.4))
    return fade_edges(h / np.max(np.abs(h)), 0, 0.01)


def make_crash(dur=1.6):
    t = tvec(dur)
    n = rng.standard_normal((2, len(t)))
    c = fft_filter(n, lambda f: H_hp(f, 5500.0, 2) * H_lp(f, 13000.0)) * np.exp(-t / 0.45)
    return fade_edges(c / np.max(np.abs(c)), 0.001, 0.05)


KICK = make_kick(f0=155, f1=50, decay=0.2)
KICK_T = make_kick(f0=130, f1=48, decay=0.22, click=0.25)    # tighter kick for the tense S2 pulse
CLAPS = [make_clap() for _ in range(4)]
HATS = [make_hat() for _ in range(4)]
SHAKERS = [make_shaker() for _ in range(4)]
CRASH = make_crash()

# --------------------------------------------------------------------------- harmony
#   MIDI voicings (pads, mid register) and bass roots
CH = {
    "Dm":  dict(pad=[50, 53, 57, 64], root=38),   # Dm(add9)
    "Bb":  dict(pad=[50, 53, 58, 65], root=34),   # Bb
    "F":   dict(pad=[48, 53, 57, 64], root=41),   # Fmaj7
    "C":   dict(pad=[48, 52, 55, 62], root=36),   # C(add9)
    "A":   dict(pad=[49, 52, 57, 64], root=33),   # A (dominant tension)
}
ARP_TONES = {"Dm": [62, 65, 69], "Bb": [58, 62, 65], "F": [53, 57, 60], "C": [48, 52, 55]}

S2_BARS = [(6.0, "Dm"), (8.0, "Bb"), (10.0, "A")]
GROOVE = {14: "Dm", 16: "Bb", 18: "F", 20: "C", 22: "Dm", 24: "Bb", 26: "F", 28: "C",
          30: "Dm", 32: "Bb", 34: "F", 36: "C", 38: "Dm", 40: "Bb", 42: "C"}

print("[score] building pads ...")
# --------------------------------------------------------------------------- PADS
# S1: dark Dm pad fading in under the drone
place(PAD, supersaw([50, 57, 62], 6.0, attack=4.0, release=0.4), 0.0, 0.16)
# S2: tension progression Dm - Bb - A (cut at 11.75 by the gap gate)
for t0, c in S2_BARS:
    dur = 1.75 if c == "A" else 2.0
    place(PAD, supersaw(CH[c]["pad"], dur, attack=0.05, release=0.35), t0, 0.32)
# S3: huge clean Dm at the drop
place(PAD, supersaw([38, 50, 53, 57, 62, 64, 69], 2.0, voices=7, cents=18, attack=0.004,
                    release=0.5), 12.0, 0.5)
# Groove 14-44
for b, c in GROOVE.items():
    notes = list(CH[c]["pad"])
    g = 0.36
    if b == 42:                       # pad lift: add octave doublings
        notes = notes + [67, 74]
        g = 0.42
    place(PAD, supersaw(notes, 2.0, attack=0.06, release=0.35), float(b), g)
# S9: resolving held chord Dm9 44 -> fade
place(PAD, supersaw([38, 50, 53, 57, 60, 64, 69], 5.6, voices=7, cents=16, attack=0.004,
                    release=0.4), 44.0, 0.42)

# time-varying low-pass with slight resonance (the "slow filter movement")
FC_PTS = np.array([
    (0.0, 200), (5.95, 650), (6.0, 600), (11.75, 2300), (12.0, 7500), (13.95, 2600),
    (14.0, 1500), (20.0, 1800), (26.0, 2000), (32.0, 2200), (38.0, 2400), (42.0, 2500),
    (43.95, 6000), (44.0, 7000), (46.0, 2600), (48.5, 1300), (50.0, 900)])


def pad_resp(f, tc):
    fc = np.interp(tc, FC_PTS[:, 0], FC_PTS[:, 1])
    lfo = np.where((tc > 14) & (tc < 42), 1.0 + 0.28 * np.sin(TWO_PI * (tc - 14.0) / 8.0), 1.0)
    fc = fc * lfo
    res = 1.0 + 0.5 * np.exp(-0.5 * (np.log2(np.maximum(f, 1) / fc) / 0.18) ** 2)
    return H_lp(f, fc, 2) * res * H_hp(f, 90.0, 2)


PAD = np.vstack([stft_filter(PAD[0], pad_resp), stft_filter(PAD[1], pad_resp)])

print("[score] bass / sub ... (%.1fs)" % (time.time() - T0))
# --------------------------------------------------------------------------- SUB (phase-continuous sine)
tt = np.arange(N) / SR
sub_m = np.full(N, 38.0)
sub_a = np.zeros(N)
seg = [(0.0, 6.0, 38)] + [(t0, t0 + 2.0, CH[c]["root"]) for t0, c in S2_BARS] + \
      [(12.0, 14.0, 38)] + [(float(b), b + 2.0, CH[c]["root"]) for b, c in GROOVE.items()] + \
      [(44.0, 50.0, 38)]
for a, b_, m in seg:
    sub_m[S(a):S(b_)] = m
# glide 15 ms between notes
k = S(0.015)
sub_m = np.convolve(np.pad(sub_m, (k, k), mode="edge"), np.ones(2 * k + 1) / (2 * k + 1), "valid")
sub_f = mtof(sub_m)
amp_pts = np.array([
    (0.0, 0.0), (3.5, 0.08), (6.0, 0.09), (6.01, 0.13), (11.74, 0.15), (11.75, 0.0),
    (12.0, 0.0), (12.6, 0.0), (13.3, 0.12), (14.0, 0.15), (43.5, 0.15), (43.98, 0.0),
    (44.0, 0.0), (45.0, 0.14), (48.0, 0.08), (50.0, 0.0)])
sub_a = np.interp(tt, amp_pts[:, 0], amp_pts[:, 1])
ph = TWO_PI * np.cumsum(sub_f) / SR
sub = np.sin(ph)
# a touch of harmonic saturation so the drone/sub translates on small speakers
sub = 0.8 * sub + 0.25 * np.tanh(2.5 * sub) * (0.6 + 0.4 * np.sin(TWO_PI * 0.15 * tt))
SUB += sub * sub_a

# --------------------------------------------------------------------------- PLUCKED BASS
BASS_NOTE = {}
for m in range(30, 56):
    BASS_NOTE[m] = pluck(m, 0.32, d0=7.0, dk=22.0, maxf=3500.0)
# S2: tense rolling 16ths (off the kick), growing
for t0, c in S2_BARS:
    r = CH[c]["root"]
    for i in range(16):
        t = t0 + i * 0.125
        if t >= 11.74 or i % 4 == 0:
            continue
        acc = [0, 0.55, 0.75, 0.6][i % 4]
        grow = 0.6 + 0.4 * (t - 6.0) / 6.0
        place(BASS, BASS_NOTE[r + 12 * (i % 4 == 2 and t >= 10.0)], t, 0.6 * acc * grow)
# Groove: driving rolling bass, 3 sixteenths after each kick
for b, c in GROOVE.items():
    r = CH[c]["root"]
    for i in range(16):
        t = b + i * 0.125
        if i % 4 == 0 or t >= 43.5:
            continue
        pos = i % 4
        note = r + (12 if pos == 2 else 0)
        place(BASS, BASS_NOTE[note], t, [0, 0.8, 0.6, 0.9][pos] * 0.75)

print("[score] drums ... (%.1fs)" % (time.time() - T0))
# --------------------------------------------------------------------------- DRUMS
kick_times = []
for i in range(12):                                  # S2: 6.0 .. 11.5, kick on every beat
    t = 6.0 + 0.5 * i
    kick_times.append(t)
    place(DRUMS, KICK_T, t, 0.28 + 0.14 * i / 11)
for i in range(int((43.5 - 14.0) / 0.5)):            # groove 14.0 .. 43.0
    t = 14.0 + 0.5 * i
    kick_times.append(t)
    place(DRUMS, KICK, t, 0.5)
# claps on 2 & 4
for b in GROOVE:
    for off in (0.5, 1.5):
        t = b + off
        place(DRUMS, CLAPS[int(t * 2) % 4], t, 0.22, 0.05)
        place(REV, CLAPS[int(t * 2) % 4], t, 0.22 * 0.35, 0.05)
# clap roll into the outro 43.0 -> 43.875
for i in range(8):
    t = 43.0 + i * 0.125
    place(DRUMS, CLAPS[i % 4], t, 0.08 + 0.2 * i / 7, 0.1 * (-1) ** i)
    place(REV, CLAPS[i % 4], t, 0.1 * i / 7)
# hats: S2 16ths from 8.0 (rising), groove offbeat 8ths, shaker 16ths
for i in range(int((11.75 - 8.0) / 0.125)):
    t = 8.0 + i * 0.125
    place(DRUMS, HATS[i % 4], t, (0.03 + 0.06 * (t - 8.0) / 3.75) * (1.0 if i % 2 else 0.6), 0.25)
for b in GROOVE:
    for i in range(16):
        t = b + i * 0.125
        if t >= 44.0:
            continue
        if i % 4 == 2:
            place(DRUMS, HATS[i % 4], t, 0.13, 0.2)
        place(DRUMS, SHAKERS[i % 4], t, [0.03, 0.045, 0.02, 0.05][i % 4], -0.35)
# soft crashes on section downbeats
for t, g in ((14.0, 0.07), (20.0, 0.04), (26.0, 0.04), (32.0, 0.04), (38.0, 0.05)):
    place(DRUMS, CRASH, t, g)
    place(REV, CRASH, t, g * 0.4)

print("[score] arpeggio ... (%.1fs)" % (time.time() - T0))
# --------------------------------------------------------------------------- ARP (S7, 32-38)
ARP_NOTE = {}


def arp_note(m):
    if m not in ARP_NOTE:
        ARP_NOTE[m] = pluck(m, 0.45, d0=6.0, dk=5.0, maxf=6500.0)
    return ARP_NOTE[m]


def arp_pool(c):
    pool = sorted({x + 12 * o for x in ARP_TONES[c] for o in range(0, 4)})
    return [p for p in pool if 55 <= p <= 93]


for j in range(48):                                   # 16ths 32.0 .. 37.875
    t = 32.0 + j * 0.125
    c = GROOVE[int(t // 2 * 2)]
    pool = arp_pool(c)
    i_start = next(i for i, p in enumerate(pool) if p >= 62)
    beat, step = j // 4, j % 4
    if t < 35.0:                                      # rising "chains": +1 chord tone per beat
        idx = i_start + beat + step
        g = 0.20 + 0.12 * (t - 32.0) / 3.0
    else:                                             # after the lock: settled figure
        idx = i_start + 4 + [0, 2, 1, 3][step]
        g = 0.17 - 0.06 * (t - 35.0) / 3.0
    idx = min(idx, len(pool) - 1)
    pan = 0.45 if j % 2 else -0.45
    fx(arp_note(pool[idx]), t, g * 1.8, pan, rev=0.35, dly=0.45, b=ARP)

print("[score] sound design ... (%.1fs)" % (time.time() - T0))
# --------------------------------------------------------------------------- SOUND DESIGN


def ui_tick(f=1650.0):
    t = tvec(0.06)
    s = np.sin(TWO_PI * f * t) * np.exp(-t / 0.010)
    c = rng.standard_normal(len(t)) * np.exp(-t / 0.0008) * 0.3
    return fade_edges(s + c, 0, 0.005)


def type_tick():
    t = tvec(0.04)
    n = rng.standard_normal(len(t)) * np.exp(-t / 0.0025)
    n = fft_filter(n, lambda f: H_bp(f, rng.uniform(1800, 2800), 2.5))
    body = np.sin(TWO_PI * rng.uniform(380, 520) * t) * np.exp(-t / 0.006) * 0.5
    s = n / (np.max(np.abs(n)) + 1e-9) + body
    return fade_edges(s, 0, 0.004)


def shimmer(dur=2.6, notes=(86, 93, 98, 100, 105), ghosts=5, attack=0.45):
    t = tvec(dur)
    out = np.zeros((2, len(t)))
    for j, m in enumerate(notes):
        f = float(mtof(m))
        for g in range(ghosts):                       # 5 "ghost copies" per partial
            det = (g - (ghosts - 1) / 2) * 3.0 + rng.uniform(-1, 1)
            trem = 0.6 + 0.4 * np.sin(TWO_PI * rng.uniform(3, 7) * t + rng.random() * 6)
            s = np.sin(TWO_PI * f * 2 ** (det / 1200) * t + rng.random() * 6) * trem
            pan = rng.uniform(-0.8, 0.8)
            out[0] += s * min(1, 1 - pan)
            out[1] += s * min(1, 1 + pan)
    env = smoothstep(t / attack) * np.exp(-np.clip(t - attack, 0, None) / (dur * 0.35))
    out *= env / (len(notes) * ghosts)
    return fade_edges(out, 0, 0.1)


def riser(dur, f_lo=250.0, f_hi=7000.0, tone=(110.0, 1320.0)):
    n = S(dur)
    u_all = np.arange(n) / n
    out = np.zeros((2, n))
    for ch in range(2):
        noise = rng.standard_normal(n)

        def rf(f, tc):
            u = np.clip(tc / dur, 0, 1)
            return H_bp(f, f_lo * (f_hi / f_lo) ** (u ** 1.4), 2.2)
        out[ch] = stft_filter(noise, rf, L=1024)
    out /= np.max(np.abs(out))
    t = np.arange(n) / SR
    f = tone[0] * (tone[1] / tone[0]) ** (u_all ** 1.6)
    ph = TWO_PI * np.cumsum(f) / SR
    trem_rate = 4 + 20 * u_all ** 2
    trem = 0.65 + 0.35 * np.sin(TWO_PI * np.cumsum(trem_rate) / SR)
    tonal = (np.sin(ph) + 0.4 * np.sin(2 * ph) + 0.2 * np.sin(3 * ph)) * trem * 0.35
    out = out * 0.8 + tonal
    out *= u_all ** 2.2
    return fade_edges(out, 0.01, 0.006)


def whoosh(dur=0.8, peak=0.45, f_lo=350.0, f_hi=3000.0, f_end=700.0, q=1.5, p0=-0.8, p1=0.8):
    n = S(dur)
    noise = rng.standard_normal(n)

    def rf(f, tc):
        u = np.clip(tc / dur, 0, 1)
        up = f_lo * (f_hi / f_lo) ** np.clip(u / peak, 0, 1)
        dn = f_hi * (f_end / f_hi) ** np.clip((u - peak) / (1 - peak), 0, 1)
        return H_bp(f, np.where(u < peak, up, dn), q)
    y = stft_filter(noise, rf, L=1024)
    u = np.arange(n) / n
    env = np.where(u < peak, np.sin(np.pi / 2 * u / peak) ** 2,
                   np.cos(np.pi / 2 * (u - peak) / (1 - peak)) ** 1.5)
    y *= env
    y /= np.max(np.abs(y))
    pan = p0 + (p1 - p0) * smoothstep(u)
    return fade_edges(np.vstack([y * np.clip(1 - pan, 0, 1), y * np.clip(1 + pan, 0, 1)]), 0.005, 0.01)


def impact(dur=3.5, tail=1.3):
    t, kick = sweep_sine(lambda t: 40 + 170 * np.exp(-t / 0.05), dur)
    kick *= np.exp(-t / 0.55) * np.clip(t / 0.001, 0, 1)
    _, drop = sweep_sine(lambda t: 32 + 50 * np.exp(-t / 0.55), dur)
    drop *= np.exp(-t / tail) * smoothstep(t / 0.02) * 0.75
    out = np.zeros((2, len(t)))
    for ch in range(2):
        nz = rng.standard_normal(len(t))
        body = fft_filter(nz, lambda f: H_lp(f, 1600.0) * H_hp(f, 60.0)) * np.exp(-t / 0.45)
        crack = fft_filter(nz, lambda f: H_hp(f, 1500.0) * H_lp(f, 9000.0)) * np.exp(-t / 0.025)
        out[ch] = 0.35 * body / np.max(np.abs(body)) + 0.25 * crack / np.max(np.abs(crack))
    out += kick + drop
    out = np.tanh(1.3 * out) / np.tanh(1.3)
    return fade_edges(out, 0.0005, 0.2)


def thump(f0=120.0, f1=45.0, dur=0.6, decay=0.22):
    t, s = sweep_sine(lambda t: f1 + (f0 - f1) * np.exp(-t / 0.06), dur)
    s *= np.exp(-t / decay) * np.clip(t / 0.002, 0, 1)
    nz = fft_filter(rng.standard_normal(len(t)), lambda f: H_lp(f, 2500.0)) * np.exp(-t / 0.015)
    return fade_edges(s + 0.25 * nz / np.max(np.abs(nz)), 0, 0.02)


def soft_hit(notes, strength=1.0):
    out = np.zeros(S(1.5))
    for m in notes:
        p = pluck(m, 1.5, d0=2.5, dk=3.5, maxf=6000.0)
        out += p / len(notes)
    th = thump(110.0, 55.0, 1.5, 0.16)
    return out * 0.9 + th * 0.45 * strength


def blip():
    a = bell(880.0, 0.25, decay=0.08)
    b = bell(1174.66, 0.35, decay=0.12)
    out = np.zeros(S(0.45))
    out[:len(a)] += a * 0.8
    out[S(0.06):S(0.06) + len(b)] += b
    return out


def lock_snap():
    t = tvec(0.5)
    out = np.zeros(len(t))
    for d, g in ((0.0, 0.5), (0.022, 1.0)):
        i = S(d)
        n = len(t) - i
        tt = t[:n]
        c = rng.standard_normal(n) * np.exp(-tt / 0.0016)
        c = fft_filter(c, lambda f: H_hp(f, 1800.0) * H_lp(f, 7000.0))
        out[i:] += g * c / np.max(np.abs(c))
    i = S(0.022)
    tt = t[:len(t) - i]
    ring = sum(a * np.sin(TWO_PI * f * tt) * np.exp(-tt / dcy)
               for f, a, dcy in ((1150.0, 0.30, 0.12), (1840.0, 0.18, 0.08), (2630.0, 0.10, 0.05)))
    out[i:] += ring
    th = thump(140.0, 70.0, 0.4, 0.07)
    out[i:i + len(th)] += th * 0.8
    return fade_edges(out, 0, 0.02)


def reverse_swell(dur, notes, gain_noise=0.6):
    src = np.zeros((2, S(3.0)))
    st = supersaw(notes, 0.12, voices=5, attack=0.002, release=0.05)
    src[:, :st.shape[1]] += st
    t = tvec(0.08)
    src[:, :len(t)] += gain_noise * rng.standard_normal((2, len(t))) * np.exp(-t / 0.02)
    wet = reverb(src, rt_lo=3.2, rt_hi=2.4, predelay=0.0)
    wet = wet + 0.3 * src
    rev = wet[:, ::-1]
    seg = rev[:, -S(dur):].copy()
    u = np.linspace(0, 1, seg.shape[1])
    seg *= u ** 1.5
    seg /= np.max(np.abs(seg))
    return fade_edges(seg, 0.01, 0.003)


def grain(f, dur):
    t = tvec(dur)
    return np.sin(TWO_PI * f * t) * np.sin(np.pi * t / dur) ** 2


def crush(x, bits=5, hold=4):
    y = x[..., ::hold].repeat(hold, axis=-1)[..., :x.shape[-1]]
    q = 2 ** (bits - 1)
    pk = np.max(np.abs(y)) + 1e-9
    return np.round(y / pk * q) / q * pk


# ---- S1  0-6
fx(ui_tick(1650.0), 0.5, 0.045, 0.0, rev=0.4)
fx(ui_tick(1960.0), 1.0, 0.045, 0.1, rev=0.4)
fx(shimmer(3.2, attack=0.4), 2.0, 0.42, rev=0.6)
TEXT = "EVERY LAUNCH IS WATCHED."
for i, ch in enumerate(TEXT):
    t = 3.0 + i * 0.8 / len(TEXT)
    fx(type_tick(), t, 0.05 if ch != " " else 0.02, rng.uniform(-0.3, 0.3), rev=0.15)
fx(riser(2.0, 220.0, 6000.0, (110.0, 880.0)), 4.0, 0.15, rev=0.25)

# ---- S2  6-12
WHOOSH_S2 = [6.5, 7.25, 8.5, 9.25, 10.5, 11.0]
for i, t in enumerate(WHOOSH_S2):
    d = 1 if i % 2 == 0 else -1
    fx(whoosh(0.55, 0.4, 500, 3500, 900, 1.8, -0.85 * d, 0.85 * d), t, 0.16, rev=0.2)
for t in (6.0, 8.0, 10.0):                           # digital glitch bursts (on top of stutter)
    tt_ = tvec(0.18)
    nz = rng.standard_normal((2, len(tt_))) * (np.sin(TWO_PI * 37 * tt_) > 0)
    nz = crush(fft_filter(nz, lambda f: H_bp(f, 1500.0, 0.8)), 3, 8) * np.exp(-tt_ / 0.08)
    fx(fade_edges(nz, 0.001, 0.01), t, 0.07, rev=0.15)
fx(reverse_swell(0.75, [38, 50, 53, 57, 62, 64]), 11.0, 0.42)

# ---- S3  12-14
fx(impact(3.5, 1.3), 12.0, 0.30, rev=0.45)
fx(whoosh(1.0, 0.45, 400, 4200, 1200, 1.4, -0.95, 0.95), 12.3, 0.20, rev=0.35)
fx(bell(1174.66, 2.0, 1.4), 13.0, 0.14, 0.0, rev=0.6, dly=0.3)
for i, m in enumerate((93, 98, 101, 105)):
    fx(bell(float(mtof(m)), 0.6, 0.25), 13.0 + 0.045 * (i + 1), 0.05, rng.uniform(-0.6, 0.6), rev=0.6)
rs = reverse_swell(0.75, [50, 57, 62], 0.9)
fx(rs, 13.25, 0.10, rev=0.2)                          # gentle lead-in to the groove

# ---- S4  14-20
for t, m in zip((14.25, 14.75, 15.25, 15.75), (62, 65, 69, 74)):
    fx(soft_hit([m, m - 12], 0.9), t, 0.30, rev=0.35)
fx(shimmer(2.6, notes=(86, 89, 93, 98), attack=0.3), 17.0, 0.45, rev=0.6)
fx(whoosh(0.8, 0.5, 350, 3000, 700, 1.5, -0.8, 0.8), 19.5, 0.22, rev=0.3)

# ---- S5  20-26
fx(blip(), 20.0, 0.16, rev=0.35, dly=0.2)
PENTA = [86, 89, 91, 93, 96, 98, 101]
for g in range(170):
    t = 20.0 + 2.95 * np.sqrt(rng.random())
    m = PENTA[rng.integers(len(PENTA))]
    gr = grain(float(mtof(m)), rng.uniform(0.04, 0.12))
    level = 0.035 * (0.35 + 0.65 * (t - 20.0) / 3.0)
    fx(gr, t, level, rng.uniform(-0.8, 0.8), rev=0.6)
suck = reverse_swell(0.3, [50, 57], 1.0)              # collapse inhale into the thwump
fx(suck, 22.7, 0.10)
fx(thump(150.0, 45.0, 0.9, 0.3), 23.0, 0.24, rev=0.3)
fx(whoosh(0.8, 0.5, 350, 3000, 700, 1.5, 0.8, -0.8), 25.5, 0.22, rev=0.3)

# ---- S6  26-32
fx(blip(), 26.0, 0.16, rev=0.35, dly=0.2)
t_ = 27.0
while t_ < 29.0:
    f = rng.uniform(900, 2300)
    fx(ui_tick(f) * 0.8, t_, 0.06 * rng.uniform(0.5, 1.0), rng.uniform(-0.6, 0.6), rev=0.1)
    t_ += rng.choice([0.03125, 0.0625, 0.0625, 0.09375])
th_ = tvec(6.6)
hum = (np.sin(TWO_PI * 146.83 * th_) + np.sin(TWO_PI * 147.33 * th_) + 0.6 * np.sin(TWO_PI * 220.0 * th_)
       + 0.25 * np.sin(TWO_PI * 293.66 * th_ + 1.0)) * (0.6 + 0.4 * np.sin(TWO_PI * 0.25 * th_))
hum *= smoothstep(th_ / 0.9) * smoothstep((6.6 - th_) / 0.9)
fx(hum, 26.0, 0.035, rev=0.2)
fx(whoosh(0.8, 0.5, 350, 3000, 700, 1.5, -0.8, 0.8), 31.5, 0.22, rev=0.3)

# ---- S7  32-38
fx(blip(), 32.0, 0.16, rev=0.35, dly=0.2)
fx(lock_snap(), 35.0 - 0.022, 0.42, rev=0.25)          # main latch transient lands exactly at 35.000
fx(whoosh(0.8, 0.5, 350, 3000, 700, 1.5, 0.8, -0.8), 37.5, 0.22, rev=0.3)

# ---- S8  38-44
for t, notes in ((38.25, [62, 69, 50]), (39.75, [65, 70, 58]), (41.25, [70, 74, 62])):
    fx(soft_hit(notes, 1.3), t, 0.28, rev=0.4)
fx(reverse_swell(0.5, [55, 60, 64], 0.8), 41.5, 0.10)  # pad lift swell into 42.0
fx(riser(1.5, 300.0, 8000.0, (147.0, 1760.0)), 42.5, 0.24, rev=0.3)

# ---- S9  44-50
fx(impact(4.0, 1.6), 44.0, 0.28, rev=0.5)
fx(shimmer(4.5, notes=(86, 93, 98, 100), attack=1.2), 44.3, 0.25, rev=0.6)
fx(bell(1174.66, 2.5, 1.6), 45.5, 0.12, 0.0, rev=0.6, dly=0.3)

print("[score] mix ... (%.1fs)" % (time.time() - T0))
# --------------------------------------------------------------------------- SIDECHAIN DUCK
duck_env = np.zeros(N)
shape_t = tvec(0.5)
shape = np.exp(-shape_t / 0.11) * smoothstep(shape_t / 0.004)
for t in kick_times:
    i0 = S(t)
    depth = 0.45 if t < 12 else 0.65
    e = min(N, i0 + len(shape))
    duck_env[i0:e] = np.maximum(duck_env[i0:e], depth * shape[:e - i0])
for t in (12.0, 44.0):                                # impacts duck the beds too
    i0 = S(t)
    sh = 0.7 * np.exp(-tvec(1.2) / 0.35)
    e = min(N, i0 + len(sh))
    duck_env[i0:e] = np.maximum(duck_env[i0:e], sh[:e - i0])
duck = 1.0 - duck_env

PAD *= duck
BASS *= duck
SUB *= duck
place(REV, PAD, 0.0, 0.22)
place(REV, BASS, 0.0, 0.05)

MUSIC = PAD + BASS + SUB + DRUMS + ARP


# --------------------------------------------------------------------------- GLITCH STUTTERS (6, 8, 10)
def stutter(buf, t):
    i0 = S(t)
    pieces = []
    plan = [(0.0625, 0, 0), (0.0625, 0, 0), (0.03125, 6, 2), (0.03125, 5, 3),
            (0.03125, 4, 4), (0.03125, 4, 6)]
    for dur, bits, hold in plan:
        n = S(dur)
        seg = buf[:, i0:i0 + n].copy()
        if bits:
            seg = crush(seg, bits, hold)
        pieces.append(fade_edges(seg, 0.001, 0.002))
    out = np.concatenate(pieces, axis=1)
    n = out.shape[1]
    xf = S(0.004)
    ramp = np.linspace(0, 1, xf)
    orig = buf[:, i0:i0 + n].copy()
    out[:, n - xf:] = out[:, n - xf:] * (1 - ramp) + orig[:, n - xf:] * ramp
    buf[:, i0:i0 + n] = out


for t in (6.0, 8.0, 10.0):
    stutter(MUSIC, t)

# --------------------------------------------------------------------------- REVERB / DELAY RETURNS
gate = np.ones(N)
gate[S(11.74):S(11.75)] = np.linspace(1, 0, S(11.75) - S(11.74))
gate[S(11.75):S(12.0)] = 0.0

pre = S(11.75)
revA = REV.copy()
revA[:, pre:] = 0.0
revB = REV.copy()
revB[:, :S(12.0)] = 0.0
cut = S(16.0)
wetA = np.zeros((2, N))
wetA[:, :cut] = reverb(revA[:, :cut])
wetA *= gate
wetB = np.zeros((2, N))
wetB[:, S(12.0) - 1:] = reverb(revB[:, S(12.0) - 1:])
wet = wetA + wetB
dly = pingpong(DLY, S(0.375), 0.42)

print("[score] master ... (%.1fs)" % (time.time() - T0))
MIX = MUSIC + SFX + 0.55 * wet + 0.5 * dly
MIX *= gate

# master EQ: control sub < 30 Hz, gentle dip in the 2-5 kHz harshness zone, tiny air
MIX = fft_filter(MIX, lambda f: H_hp(f, 30.0, 3) * H_bell(f, 3200.0, -2.5, 1.6) * H_bell(f, 11000.0, 1.0, 2.0)
                     * H_bell(f, 40.0, -2.0, 1.2))

# final fade 48.5 -> 50.0 (to true silence)
fade = np.ones(N)
i0 = S(48.5)
fade[i0:] = np.cos(np.linspace(0, np.pi / 2, N - i0)) ** 2
MIX *= fade
MIX *= gate                                           # re-assert the silence gap after the EQ


def limiter(x, thr, look=0.004, release=0.09):
    a = np.max(np.abs(x), axis=0)
    B = S(look)
    nb = int(np.ceil(len(a) / B))
    ap = np.zeros(nb * B)
    ap[:len(a)] = a
    bm = ap.reshape(nb, B).max(axis=1)
    bm = np.maximum.reduce([bm, np.roll(bm, -1), np.roll(bm, 1)])
    g = np.minimum(1.0, thr / np.maximum(bm, 1e-9))
    coef = 1.0 - np.exp(-look / release)
    gs = g.copy()
    for i in range(1, nb):
        r = gs[i - 1] + (1.0 - gs[i - 1]) * coef
        gs[i] = g[i] if g[i] < r else r
    gain = np.interp(np.arange(len(a)), np.arange(nb) * B, gs)
    gain = np.minimum(gain, np.interp(np.arange(len(a)), np.arange(nb) * B + B - 1, gs))
    return x * gain


MIX /= np.max(np.abs(MIX))
MIX = limiter(MIX, 0.7)
MIX = np.tanh(1.1 * MIX / 0.6) * 0.6 / np.tanh(1.1)   # gentle soft-clip glue
MIX = limiter(MIX, 0.6)
MIX *= dbg(-1.0) * 0.998 / np.max(np.abs(MIX))
MIX[:, S(11.75):S(12.0)] = 0.0
MIX[:, -1] = 0.0

assert np.all(np.isfinite(MIX))
pcm = np.round(MIX.T * 32767.0).astype("<i2")
with wave.open(OUT, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())
pk = np.max(np.abs(pcm)) / 32768.0
print("[score] wrote %s  frames=%d  peak=%.2f dBFS  (%.1fs)" %
      (OUT, pcm.shape[0], 20 * np.log10(pk), time.time() - T0))
