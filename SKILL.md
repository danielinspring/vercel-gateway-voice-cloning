---
name: vercel-gateway-voice-cloning
description: Use when generating cloned-voice narration or voiceovers through Vercel AI Gateway (Fish Audio s2.1-pro, Mistral Voxtral TTS 3), prototyping with free edge-tts before paid synthesis, fixing volume drift or clipping in cloned TTS, or verifying pronunciation of technical terms with Whisper.
---

# Vercel AI Gateway Voice Cloning & Audio QA

## Overview

Two-stage voiceover pipeline: prototype timing and pacing for free with `edge-tts`, then swap in a cost-effective cloned voice via Vercel AI Gateway (`fish-audio/s2.1-pro` or `mistral/voxtral-mini-tts-3`) using lossless/leveled audio and automated Whisper pronunciation verification.

## When to Use

- Turning a presentation, explainer, or narration script into cloned-voice audio via `AI_GATEWAY_API_KEY`.
- Choosing between `fish-audio/s2.1-pro` (\$15/1M chars) and `mistral/voxtral-mini-tts-3` (\$16/1M chars).
- Fixing cloned TTS audio that clips/crackles on opening syllables, fades quieter over long paragraphs, or mispronounces domain terminology.

Do **not** use for real-time bidirectional voice chat (use Realtime WebSocket models instead).

## Model Comparison (Vercel AI Gateway)

| Model | Cloning Input via Gateway | Cost / 1M chars | Strengths | Required Settings / Gotchas |
| --- | --- | --- | --- | --- |
| `edge-tts` (local, free) | Preset neural voices (`en-US-JennyNeural`, `ko-KR-SunHiNeural`) | \$0 | Instant free timing & layout validation | Emits MP3; trim silence and convert to PCM WAV before measuring duration. |
| `mistral/voxtral-mini-tts-3` | Inline base64 `providerOptions.mistral.refAudio` (no external account needed) | \$16 | Zero-shot cloning directly from a local 8–10s file | Gateway 256 KiB payload ceiling → compress ref to 24kHz 64kbps mono MP3 (< 10s). **Level the reference audio first** or Voxtral clones any volume fade-down; apply `dynaudnorm=f=150:g=5` + `loudnorm`. |
| `fish-audio/s2.1-pro` | Pre-registered Fish Audio Model ID (`voice` + `providerOptions.fishAudio.referenceId`) | \$15 | Most natural timbre, flat intra-clip loudness (±1 dB), lossless `wav` output | Gateway ignores inline `references` base64 and picks a random voice unless `referenceId` is registered at `fish.audio`. Use `outputFormat: 'wav'`, `latency: 'normal'`, `volume: -2`, `normalizeLoudness: false`, `temperature: 0.55`, `topP: 0.75`, and **pure 2-pass linear `loudnorm` (NO `dynaudnorm`)**. |

## Core Workflow

1. **Prototype free (`edge-tts`):** Synthesize per-segment MP3s → `ffmpeg` silence-trim (`reverse → silenceremove → reverse`) → `44.1 kHz` mono PCM WAV → measure exact durations via `ffprobe`.
2. **Prepare a clean 8–10s reference clip:** Level the user's raw recording to flat `-18 LUFS` at `24 kHz` mono so the cloning model never inherits room fade-down.
3. **A/B test on 2 short clips first:** Run one opening line + one domain-terminology sentence (`node scripts/gateway_tts.mjs --mode=ab ...`) before synthesizing the full script.
4. **Normalize by model type (`scripts/audio_utils.py`):**
   - **Fish Audio (`--linear`):** `highpass=f=65` → silence trim → **2-pass linear `loudnorm=I=-18:TP=-2.0:LRA=11:linear=true`**. Zero dynamic pumping, zero distortion.
   - **Voxtral (default):** `highpass=f=65` → silence trim → `dynaudnorm=f=150:g=5:m=10:p=0.9` → `loudnorm=I=-18:TP=-1.5:LRA=7`.
5. **Verify pronunciation with Whisper & patch single clips:** Run `whisper --model base.en` on generated WAVs. Keep display text clean in `script.json` and add an optional `"ttsText"` field only for segments that need phonetic adjustment, then re-synthesize only those IDs with `--mode=one --id=<seg_id>`.

## Output Contract (for Downstream Video Skills)

Produces `audio/manifest.json` + silence-trimmed `44.1 kHz` mono WAVs + Rhubarb-compatible `mouthCues` JSON (`{metadata, mouthCues: [{start, end, value}]}`), directly consumable by `sprite-character-presenter`.

## Bundled Scripts

Invoke through their interpreter (never bare executable paths):
- `node scripts/gateway_tts.mjs --help` — A/B test (`--mode=ab`), full script (`--mode=all`), or single-segment re-synthesis (`--mode=one --id=<id>`), with `< 200 KiB` payload guard and API key redaction.
- `python3 scripts/audio_utils.py --help` — Silence-trim, 2-pass linear or dynamic loudness normalization, `ffprobe` duration, and Rhubarb / native Python RMS+ZCR viseme fallback.

## Common Mistakes

| Symptom | Root Cause | Fix |
| --- | --- | --- |
| Fish Audio returns a random or wrong-gender voice | Passed inline base64 `references` through Vercel AI Gateway (unsupported; silently ignored) | Upload leveled sample to `fish.audio`, copy Model ID, pass `--voice=<ID>` |
| Fish Audio opening crackles / sounds clipped | Default MP3 + internal `normalizeLoudness: true` slams peaks to `-0.9 dB` | Use `outputFormat: 'wav'`, `volume: -2`, `normalizeLoudness: false`, `temperature: 0.55` |
| Fish Audio surges and crackles mid-sentence after post-processing | Applied `dynaudnorm` to already-flat Fish Audio WAV | Switch to **2-pass linear `loudnorm`** (`--linear`) with zero dynamic compression |
| Voxtral fades quieter (-13 dB) over 20s paragraphs | Un-leveled reference audio faded downward; Voxtral cloned the volume decay | Level reference clip to flat `-18 LUFS` before encoding, and use `dynaudnorm=f=150:g=5` |
| HTTP 413 on Vercel AI Gateway | Raw WAV base64 exceeded 256 KiB frame limit | Auto-compress reference to <=10s mono `24 kHz` `64 kbps` MP3 (< 110 KiB base64) |
| Hyphenated phonetic respellings (`Rev-lih-mid`) sound unnatural | Hyphens cause syllable breaks or vowel shifts (`"revli meat"`) | Prefer natural lead-in phrasing (`"First, Revlimid..."`) or test with Whisper before committing |
