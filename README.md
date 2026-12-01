# vercel-gateway-voice-cloning

An Agent Skill (compatible with Antigravity, Claude Code, and Codex) for producing **clean, broadcast-leveled, cloned-voice narration** through **Vercel AI Gateway** (`fish-audio/s2.1-pro`, `mistral/voxtral-mini-tts-3`) and **WaveSpeed AI** (`wavespeed-ai/qwen3-tts/voice-clone`, `wavespeed-ai/omnivoice/voice-clone`, `minimax/voice-clone` + `minimax/speech-2.8-hd/turbo`), with a free `edge-tts` prototyping stage (English `en-US-JennyNeural` and Korean `ko-KR-SunHiNeural` / 무료 Microsoft 한국어 음성 SunHi) and automated Whisper pronunciation QA.

---

## Why This Skill Exists

Zero-shot voice cloning via API is affordable and fast, and users often have credits on either **Vercel AI Gateway** or **WaveSpeed AI** (or want to A/B-test across both). Four subtle audio traps ruin naive runs:

1. **Fish Audio random-voice trap on Vercel AI Gateway:** Passing inline base64 `references` is silently ignored by the gateway; you must pass a registered Fish Audio Model ID via `--voice` / `providerOptions.fishAudio.referenceId`.
2. **Fish Audio opening clipping (`-0.9 dB`):** Default MP3 output + internal `normalizeLoudness: true` saturates opening plosives. Switching to lossless `wav` + `volume: -2` + `normalizeLoudness: false` + **pure 2-pass linear `loudnorm`** (no `dynaudnorm`!) eliminates distortion completely.
3. **Voxtral volume decay (`-13 dB` over 25s):** If your raw reference clip naturally gets quieter over 10 seconds, Voxtral clones that fade-down into every generated clip. Leveling the reference clip to flat `-18 LUFS` at `24 kHz` fixes the decay at the source.
4. **Silent mispronunciations of technical terms:** Running local `whisper` on generated WAVs catches mangled drug/scientific terms (`ubiquitin`, `Revlimid`, `Thalidomide`) before you spend time rendering video, and `--mode=one --id=<seg_id>` regenerates only the single broken clip.

---

## Supported Providers & Models

| Provider | Model | Type | Key Env Var |
| --- | --- | --- | --- |
| Free local (`edge-tts`) | `en-US-JennyNeural` | Free English prototyping | *(none)* |
| Free local (`edge-tts`) | `ko-KR-SunHiNeural` (무료 Microsoft 한국어 음성 SunHi) | Free Korean prototyping | *(none)* |
| Vercel AI Gateway | `fish-audio/s2.1-pro` | Persistent Fish Model ID | `AI_GATEWAY_API_KEY` |
| Vercel AI Gateway | `mistral/voxtral-mini-tts-3` | Zero-shot inline reference | `AI_GATEWAY_API_KEY` |
| WaveSpeed AI | `wavespeed-ai/qwen3-tts/voice-clone` | Zero-shot (~10 languages) | `WAVESPEED_API_KEY` |
| WaveSpeed AI | `wavespeed-ai/omnivoice/voice-clone` | Zero-shot (600+ languages) | `WAVESPEED_API_KEY` |
| WaveSpeed AI | `minimax/voice-clone` → `minimax/speech-2.8-hd` / `speech-2.8-turbo` | Persistent `custom_voice_id` (\$1.60 clone + per-char TTS) | `WAVESPEED_API_KEY` |

---

## Real-World Benchmark Example (4-Minute Scientific Talk)

From a real 19-segment English pharmacology presentation (*Revlimid / Lenalidomide*, ~437 words):

| Metric | Naive Run | After Applying This Skill |
| --- | --- | --- |
| **Voxtral 25s intra-clip volume drift** | `-25.9 → -40.7 dB` (-14.8 dB drop) | `-22.4 ~ -24.9 dB` (±1.5 dB raw, `-18 LUFS` leveled) |
| **Fish Audio opening peak & RMS** | `-0.9 dB` peak / `-9.8 dB` RMS (audible crackle) | `-11.0 dB` raw peak → `-3.1 dB` peak / `-18.0 LUFS` linear (zero distortion) |
| **Cross-clip loudness spread** | `15.5 LU` | `0.06 LU` (Fish linear) / `1.7 LU` (Voxtral) |
| **Full 4-min synthesis cost** | ~\$0.04 | ~\$0.04 (+ ~\$0.002 per single-clip `--mode=one` fix) |

---

## Quick Start

### 1. Install the Skill

```bash
# Cross-runtime (Antigravity, Codex, Claude Code)
ln -s /path/to/vercel-gateway-voice-cloning ~/.agents/skills/vercel-gateway-voice-cloning
ln -s /path/to/vercel-gateway-voice-cloning ~/.claude/skills/vercel-gateway-voice-cloning
ln -s /path/to/vercel-gateway-voice-cloning ~/.gemini/config/skills/vercel-gateway-voice-cloning
```

### 2. Install Script Dependencies & API Key(s)

```bash
cd scripts && npm install
pip install -r requirements.txt
cp ../.env.example ../.env.local
# Add AI_GATEWAY_API_KEY and/or WAVESPEED_API_KEY inside .env.local (never commit .env.local!)
```

### 3. Prototype for Free with `edge-tts` (English or Korean SunHi)

```bash
# English prototype (Jenny)
edge-tts --voice en-US-JennyNeural --text "Hi everyone. Today I'll be presenting..." --write-media proto_en.mp3

# 무료 Microsoft 한국어 음성 (SunHi)
edge-tts --voice ko-KR-SunHiNeural --text "안녕하세요. 오늘은 핵심 내용을 간단히 소개하겠습니다." --write-media proto_ko.mp3
```

### 4. Run an A/B Cloning Test (One, Some, or All Models)

```bash
# Vercel AI Gateway: Mistral Voxtral 3 (direct local file, zero external registration)
node scripts/gateway_tts.mjs \
  --mode=ab \
  --model=mistral/voxtral-mini-tts-3 \
  --script=examples/script.example.json \
  --ref=path/to/my_10s_voice.wav \
  --ref-text="Hi everyone. Today I'll be presenting..." \
  --out=./out_ab

# WaveSpeed AI: compare both zero-shot models (Qwen3 + OmniVoice)
node scripts/gateway_tts.mjs \
  --mode=ab \
  --provider=wavespeed \
  --script=examples/script.example.json \
  --ref=path/to/my_10s_voice.wav \
  --ref-text="Hi everyone. Today I'll be presenting..." \
  --out=./out_ab

# Cross-provider A/B: pick any exact subset across Gateway & WaveSpeed
node scripts/gateway_tts.mjs \
  --mode=ab \
  --models=mistral/voxtral-mini-tts-3,wavespeed-ai/qwen3-tts/voice-clone,wavespeed-ai/omnivoice/voice-clone \
  --script=examples/script.example.json \
  --ref=path/to/my_10s_voice.wav \
  --out=./out_ab

# WaveSpeed AI MiniMax (2-step): 1) register custom_voice_id ($1.60 once), 2) synthesize
node scripts/gateway_tts.mjs \
  --mode=clone \
  --model=minimax/voice-clone \
  --voice=MyVoice2026 \
  --minimax-target=speech-2.8-hd \
  --ref=path/to/my_10s_voice.wav \
  --out=./out_clone

node scripts/gateway_tts.mjs \
  --mode=ab \
  --model=minimax/speech-2.8-hd \
  --voice=MyVoice2026 \
  --script=examples/script.example.json \
  --out=./out_ab
```

### 5. Synthesize Full Script or Fix a Single Clip

```bash
# Full script (works with any Gateway or WaveSpeed model)
node scripts/gateway_tts.mjs \
  --mode=all \
  --model=wavespeed-ai/qwen3-tts/voice-clone \
  --script=examples/script.example.json \
  --ref=path/to/my_10s_voice.wav \
  --out=./raw_audio

# Pure 2-pass linear normalization (-18 LUFS) + lip-sync cues JSON
python3 scripts/audio_utils.py --in-dir ./raw_audio --out-dir ./processed --linear

# Re-synthesize ONLY one segment after editing ttsText in script.json
node scripts/gateway_tts.mjs \
  --mode=one --id=s1_01 \
  --model=wavespeed-ai/qwen3-tts/voice-clone \
  --script=examples/script.example.json \
  --ref=path/to/my_10s_voice.wav \
  --out=./raw_audio
```

---

## Pairing with `sprite-character-presenter`

This skill emits `audio/manifest.json`, silence-trimmed `44.1 kHz` mono PCM WAVs, and Rhubarb-compatible `mouthCues` JSON — ready to drop straight into the companion **`sprite-character-presenter`** skill to render a 1080p Remotion presentation video.

## License

MIT
