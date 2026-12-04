# AGORAND — motion explainer (spec shared by visuals + audio)

Output: 1920x1080, 60 fps, **50.0 s** exactly. Tempo **120 BPM** (beat = 0.5 s, bar = 2.0 s). All scene
boundaries land on bar lines so picture and music lock. Times below are absolute seconds.

## Brand rules (hard)
- Black and ash only: background #050505, text #ECECEC, secondary #A9A9A9 / #8A8A8A, hairlines rgba(236,236,236,.12-.25).
  White glow allowed. NO colour hues at all.
- Fonts: Michroma (display, uppercase, wide tracking), Instrument Sans (body), Martian Mono (labels, small caps, tracking .2em+).
- Logo: `brand/logo.svg` (A with tilted orbit ring and a glowing particle). Wordmark: "AGORAND" in Michroma, tracking .16em.
- Very clean: generous negative space, one idea per scene, hairline geometry, particles, rings. No boxes/cards, no emoji,
  no fake numbers/prices/volumes/stats (abstract glyphs or scrambled characters are fine).
- Motion language: easing = expo/quint in-out, staggered character reveals, particles in "superposition" (ghost copies
  that collapse to one), elliptical "privacy rings" orbiting, glitch only in the problem scene.

## Timeline / cue sheet
| # | Time | Picture | Text on screen | Audio cue |
|---|------|---------|----------------|-----------|
| S1 | 0.0–6.0 | Black. One particle fades in at centre (0.5). At 2.0 it splits into 5 ghost copies (superposition), shimmering. At 4.0 a thin scan line passes. | 1.0: label `ON-CHAIN, EVERYTHING IS VISIBLE` (mono, small). 3.0: `EVERY LAUNCH IS WATCHED.` (display, mid) | Sub drone fades in 0.0. Soft tick at 0.5, 1.0. Shimmer swell at 2.0. Typing ticks per char 3.0–3.8. Riser 4.0→6.0. |
| S2 | 6.0–12.0 | Problem. A launch node at centre; dozens of wallet lines (hex strings like `7xKp…9fQ2`, random, fake-looking but NOT real addresses) streak in from edges and snap onto it — snipers. Copies of the token glyph clone around it (copycats). Slight RGB-free glitch (offset slices, white only). | 6.0 `SNIPERS FRONT-RUN.` 8.0 `COPYCATS CLONE.` 10.0 `YOUR WALLET IS PUBLIC.` (each replaces the last, glitch in/out) | Beat enters 6.0 (kick on beats, tense). Glitch stutters at 6.0, 8.0, 10.0. Whoosh for each streak burst. Big reverse-swell 11.0→12.0, then silence gap 11.75–12.0. |
| S3 | 12.0–14.0 | DROP. Everything collapses into the centre point (implosion), flash, then the logo draws: A strokes draw on, orbit ring sweeps around, particle ignites. Wordmark AGORAND reveals letter by letter. | `AGORAND` | Impact + sub drop at 12.0 (huge, clean). Orbit whoosh 12.3. Sparkle ping 13.0 (particle ignite). |
| S4 | 14.0–20.0 | Logo moves up/small; headline kinetic type, word by word, then sub-line. Rings slowly orbit behind. | 14.25 `THE FIRST` 14.75 `PRIVACY` 15.25 `QUANTUM` 15.75 `LAUNCHPAD` ; 17.0 `POWERED BY HELIUS PRIVACY RINGS` (secondary colour) | Full groove from 14.0 (pad, bass, kick, hats). Soft hit on each headline word (14.25/14.75/15.25/15.75). Shimmer at 17.0. Transition whoosh 19.5. |
| S5 | 20.0–26.0 | Feature 01 — SUPERPOSITION LAUNCH. A wave of particles in superposition (each with ghosts); a hidden timer ring with no numbers (the reveal moment is unknown); at 23.0 the wave collapses into a single clean line = one clearing price. | Label `01 / ANTI-SNIPE` ; title `SUPERPOSITION LAUNCHES` ; 23.0 body `Hidden reveal. One clearing price for everyone. Bots have nothing to aim at.` | Section blip 20.0. Granular shimmer under 20–23. Collapse "thwump" 23.0. Whoosh 25.5. |
| S6 | 26.0–32.0 | Feature 02 — PRIVACY RINGS. A wallet node; concentric tilted rings orbit it; amounts float out as numbers that scramble into masked glyphs (▒▒▒ or •••). Deposits/withdrawals shown as lines entering/leaving the ring. | Label `02 / HELIUS PRIVACY RINGS` ; title `PRIVATE BY DEFAULT` ; body `Payments, balances and payouts are encrypted. Only you can see yours.` | Blip 26.0. Data-scramble ticks 27–29. Low ring hum. Whoosh 31.5. |
| S7 | 32.0–38.0 | Feature 03 — SEALED DEV VAULT. 67 thin vertical hash chains rise (Winternitz one-time signature visual), a circular 24h time-lock dial sweeps; lock closes with a clean snap at 35.0. | Label `03 / QUANTUM-RESISTANT` ; title `SEALED DEV VAULT` ; body `Winternitz-signed. 24-hour time lock. No rug in the dark.` | Blip 32.0. Rising arpeggio of chains 32–35. Lock "snap" 35.0. Whoosh 37.5. |
| S8 | 38.0–44.0 | Feature row — three quick pillars appear in sequence as hairline icons + words: ENTANGLED PAIRS (two particles mirrored), CLONE SHIELD (a glyph with its copies fading out), FEE SHARE (a ring splitting to holders). | 38.25 `ENTANGLED PAIRS` 39.75 `CLONE SHIELD` 41.25 `$AGORAND FEE SHARE` ; 42.5 small line `Double-entry ledger. No double payouts.` | Hit on each pillar (38.25, 39.75, 41.25). Pad lift 42.0. Riser 42.5→44.0. |
| S9 | 44.0–50.0 | Outro. All particles converge into the full logo + wordmark centered; headline small below; final line. Hold, then slow fade to black from 48.5 to 50.0. | Logo + `AGORAND` ; `THE FIRST PRIVACY QUANTUM LAUNCHPAD` ; `POWERED BY HELIUS PRIVACY RINGS` ; 45.5 `ENTER THE LAUNCHPAD` (mono label) ; `@agorand` | Final impact 44.0, music resolves on a held chord 44–48.5, tail fade to silence by 50.0. Soft ping 45.5. |

## Deliverable contracts
- Visuals: `motion/scene.html` — self-contained (Google Fonts link allowed; inline the logo SVG). Renders at exactly
  1920x1080 CSS px. MUST expose `window.seek(t)` (t in seconds, 0 ≤ t ≤ 50) that draws the exact frame for time t
  deterministically (seeded RNG, no Date.now/performance.now/requestAnimationFrame dependence, no CSS transitions/animations).
  Expose `window.ready` = a Promise resolving once fonts are loaded. Opening the file normally may also autoplay
  using rAF for preview, but seek() must not depend on it.
- Audio: `motion/score.wav` — 48 kHz, 16-bit stereo PCM, exactly 50.0 s (2,400,000 frames), peak ≤ -1 dBFS,
  original synthesis only (numpy is available; no scipy, no downloads, no samples).
