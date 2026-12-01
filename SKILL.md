---
name: vercel-gateway-voice-cloning
description: Use when generating cloned-voice narration or voiceovers through Vercel AI Gateway (Fish Audio s2.1-pro, Mistral Voxtral TTS 3) or WaveSpeed AI (Qwen3 TTS Voice Clone, OmniVoice Voice Clone, MiniMax Voice Clone + Speech 2.8 HD/Turbo), prototyping for free with edge-tts (English Jenny or Korean SunHi / 무료 Microsoft 한국어 음성), fixing volume drift or clipping in cloned TTS, or verifying pronunciation of technical terms with Whisper.
---

# Voice Cloning & Audio QA (Vercel AI Gateway + WaveSpeed AI)

## Overview

Two-stage voiceover pipeline:
1. **Prototype for free (`edge-tts`):** Validate timing, pacing, and slide layout at \$0 using Microsoft neural voices — English (`en-US-JennyNeural`) or Korean (`ko-KR-SunHiNeural`, 무료 Microsoft 한국어 음성 SunHi).
2. **Synthesize with a cloned voice** using **Vercel AI Gateway** (`AI_GATEWAY_API_KEY`), **WaveSpeed AI** (`WAVESPEED_API_KEY`), or both side-by-side for A/B comparison, followed by broadcast loudness normalization and automated Whisper pronunciation QA.

## When to Use

- Turning a presentation, explainer, or narration script into cloned-voice audio via `AI_GATEWAY_API_KEY` and/or `WAVESPEED_API_KEY`.
- Prototyping English or Korean narration for free (`en-US-JennyNeural` or `ko-KR-SunHiNeural`) before spending TTS credits.
- Choosing or A/B-testing across Vercel AI Gateway (`fish-audio/s2.1-pro`, `mistral/voxtral-mini-tts-3`) and WaveSpeed AI (`wavespeed-ai/qwen3-tts/voice-clone`, `wavespeed-ai/omnivoice/voice-clone`, `minimax/voice-clone` + `minimax/speech-2.8-hd/turbo`).
- Fixing cloned TTS audio that clips/crackles on opening syllables, fades quieter over long paragraphs, or mispronounces domain terminology.

Do **not** use for real-time bidirectional voice chat (use Realtime WebSocket models instead).

## Provider & Model Selection Policy

- **Direct request:** If the user specifies a model, provider, or `custom_voice_id` (e.g., `minimax/speech-2.8-hd` with an existing `custom_voice_id`, or `wavespeed-ai/qwen3-tts/voice-clone`), proceed directly with what they asked. Only pause if a required input is missing (API key, `--ref` clip, `custom_voice_id`, etc.).
- **Open request:** If the user does not specify a provider or model, ask which provider(s) and/or model(s) they want to use — **one, a subset, or all** (based on which credits they have, or starting with free `edge-tts` Jenny / Korean SunHi) — and guide them through setup.
- **Cost guard for MiniMax cloning:** Always confirm with the user before running `--mode=clone --model=minimax/voice-clone` because it incurs a **\$1.60 one-time fee** per `custom_voice_id` (and the ID must be used in a speech request within 7 days to persist).

## Model Comparison

| Provider | Model | Cloning Input | Approx. Cost | Strengths | Required Settings / Gotchas |
| --- | --- | --- | --- | --- | --- |
| Free local (`edge-tts`) | `en-US-JennyNeural` | Preset English neural voice | \$0 | Instant free English timing & layout validation | Emits MP3; trim silence and convert to `44.1 kHz` PCM WAV before measuring duration. |
| Free local (`edge-tts`) | `ko-KR-SunHiNeural` (무료 Microsoft 한국어 음성 SunHi) | Preset Korean neural voice | \$0 | Instant free Korean timing & layout validation | Emits MP3; run `edge-tts --voice ko-KR-SunHiNeural --text "..." --write-media out.mp3`, then trim & convert to WAV. |
| Vercel AI Gateway | `mistral/voxtral-mini-tts-3` | Inline base64 `providerOptions.mistral.refAudio` (no external account) | \$16 / 1M chars | Zero-shot cloning directly from a local 8–10s file | Gateway 256 KiB payload ceiling → compress ref to 24kHz 64kbps mono MP3 (< 10s). **Level the reference audio first** or Voxtral clones volume fade-down; apply `dynaudnorm=f=150:g=5` + `loudnorm`. |
| Vercel AI Gateway | `fish-audio/s2.1-pro` | Pre-registered Fish Audio Model ID (`--voice=<ID>`) | \$15 / 1M chars | Most natural timbre, flat intra-clip loudness (±1 dB), lossless `wav` output | Gateway ignores inline `references` base64 and picks a random voice unless `referenceId` is registered at `fish.audio`. Use `outputFormat: 'wav'`, `volume: -2`, `normalizeLoudness: false`, `temperature: 0.55`, and **2-pass linear `loudnorm` (`--linear`, NO `dynaudnorm`)**. |
| WaveSpeed AI | `wavespeed-ai/qwen3-tts/voice-clone` | Uploaded 3–10s reference clip (auto-uploaded via `/media/upload/binary`) | ~\$0.005 (<100 chars) / ~\$0.05 per 1k chars | Fast zero-shot cloning across ~10 languages (EN, KO, ZH, JA, etc.) with optional `--language` & `--ref-text` | No 256 KiB inline ceiling because the CLI uploads the leveled reference clip once per run. |
| WaveSpeed AI | `wavespeed-ai/omnivoice/voice-clone` | Uploaded 3–10s reference clip (auto-uploaded via `/media/upload/binary`) | \$0.005 (<100 chars) / \$0.05 per 1k chars | Broadest zero-shot multilingual coverage (600+ languages), supports `--speed` & `--ref-text` | Provide `--ref-text` matching the reference clip for best speaker similarity. |
| WaveSpeed AI | `minimax/voice-clone` → `minimax/speech-2.8-hd` / `speech-2.8-turbo` (also `2.6` / `02`) | 2-step: `--mode=clone` creates reusable `custom_voice_id`, then pass `--voice=<ID>` | \$1.60/clone + ~\$0.10/1k (HD) or \$0.06/1k (Turbo) | Studio-grade 40+ language synthesis, supports emotion/speed/pitch and pause tags `<#0.5#>` | `custom_voice_id` must be ≥8 chars, start with a letter, and contain both letters & numbers. Must be used within 7 days to persist. |

## Core Workflow

1. **Prototype free (`edge-tts`):** Synthesize per-segment MP3s using `en-US-JennyNeural` (English) or `ko-KR-SunHiNeural` (무료 Microsoft 한국어 음성 SunHi) → `ffmpeg` silence-trim (`reverse → silenceremove → reverse`) → `44.1 kHz` mono PCM WAV → measure exact durations via `ffprobe`.
2. **Prepare a clean 8–10s reference clip:** The CLI automatically trims leading silence and levels the reference to flat `-18 LUFS` at `24 kHz` mono so cloning models never inherit room fade-down.
3. **A/B test on 2 short clips first:** Run one opening line + one domain-terminology sentence (`node scripts/gateway_tts.mjs --mode=ab ...`) across whichever provider(s)/model(s) the user chose (`--provider=gateway|wavespeed|all` or `--models=id1,id2`) before synthesizing the full script.
   - If testing MiniMax on WaveSpeed and no `custom_voice_id` exists yet, confirm the \$1.60 clone fee and run `--mode=clone --model=minimax/voice-clone --voice=<MyVoice2026> --ref=<audio>` first.
4. **Normalize by model type (`scripts/audio_utils.py`):**
   - **Flat/lossless models (Fish Audio, MiniMax HD, Qwen3/OmniVoice when level is steady) (`--linear`):** `highpass=f=65` → silence trim → **2-pass linear `loudnorm=I=-18:TP=-2.0:LRA=11:linear=true`**. Zero dynamic pumping, zero distortion.
   - **Models with intra-clip level drift (Voxtral, or any clip that fades mid-paragraph) (default):** `highpass=f=65` → silence trim → `dynaudnorm=f=150:g=5:m=10:p=0.9` → `loudnorm=I=-18:TP=-1.5:LRA=7`.
5. **Verify pronunciation with Whisper & patch single clips:** Run `whisper --model base.en` (or `base` / `small` for Korean/multilingual) on generated WAVs. Keep display text clean in `script.json` and add an optional `"ttsText"` field only for segments that need phonetic adjustment, then re-synthesize only those IDs with `--mode=one --id=<seg_id>`.

## Output Contract (for Downstream Video Skills)

Produces `audio/manifest.json` + silence-trimmed `44.1 kHz` mono WAVs + Rhubarb-compatible `mouthCues` JSON (`{metadata, mouthCues: [{start, end, value}]}`), directly consumable by `sprite-character-presenter`.

## Bundled Scripts

Invoke through their interpreter (never bare executable paths):
- `node scripts/gateway_tts.mjs --help` — Supports Vercel AI Gateway and WaveSpeed AI: A/B test (`--mode=ab`), full script (`--mode=all`), single-segment re-synthesis (`--mode=one --id=<id>`), and MiniMax voice registration (`--mode=clone`), with `--provider=gateway|wavespeed|all`, comma-separated `--models=...`, `< 200 KiB` gateway payload guard, WaveSpeed media upload + polling, and dual API key redaction.
- `python3 scripts/audio_utils.py --help` — Silence-trim, 2-pass linear or dynamic loudness normalization, `ffprobe` duration, and Rhubarb / native Python RMS+ZCR viseme fallback.

## Common Mistakes

| Symptom | Root Cause | Fix |
| --- | --- | --- |
| Fish Audio returns a random or wrong-gender voice | Passed inline base64 `references` through Vercel AI Gateway (unsupported; silently ignored) | Upload leveled sample to `fish.audio`, copy Model ID, pass `--voice=<ID>` |
| Fish Audio opening crackles / sounds clipped | Default MP3 + internal `normalizeLoudness: true` slams peaks to `-0.9 dB` | Use `outputFormat: 'wav'`, `volume: -2`, `normalizeLoudness: false`, `temperature: 0.55` |
| Fish Audio surges and crackles mid-sentence after post-processing | Applied `dynaudnorm` to already-flat Fish Audio WAV | Switch to **2-pass linear `loudnorm`** (`--linear`) with zero dynamic compression |
| Voxtral fades quieter (-13 dB) over 20s paragraphs | Un-leveled reference audio faded downward; Voxtral cloned the volume decay | Level reference clip to flat `-18 LUFS` before encoding, and use `dynaudnorm=f=150:g=5` |
| HTTP 413 on Vercel AI Gateway | Raw WAV base64 exceeded 256 KiB frame limit | Auto-compress reference to <=10s mono `24 kHz` `64 kbps` MP3 (< 110 KiB base64) |
| WaveSpeed `minimax/voice-clone` rejects `custom_voice_id` | ID is too short, starts with a digit, or lacks both letters and numbers | Use an ID ≥8 chars starting with a letter with letters + digits (e.g., `MyVoice2026`) |
| MiniMax `custom_voice_id` stops working after a week | WaveSpeed purges unused MiniMax voice IDs after 7 days | Run at least one `minimax/speech-*` synthesis within 7 days of cloning |
| Hyphenated phonetic respellings (`Rev-lih-mid`) sound unnatural | Hyphens cause syllable breaks or vowel shifts (`"revli meat"`) | Prefer natural lead-in phrasing (`"First, Revlimid..."`) or test with Whisper before committing |
