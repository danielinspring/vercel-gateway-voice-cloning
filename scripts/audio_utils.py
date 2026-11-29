#!/usr/bin/env python3
"""Silence-trim, loudness-normalize (linear 2-pass or dynaudnorm), measure duration, and generate lip-sync cues.

Usage:
  python3 scripts/audio_utils.py --in-dir ./raw_audio --out-dir ./processed --linear
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path

import numpy as np
from scipy.io import wavfile


def ffprobe_duration(wav_path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "csv=p=0", str(wav_path),
        ],
        text=True,
    ).strip()
    return float(out)


def generate_mouth_cues_from_wav(wav16: Path) -> dict:
    """Native Python RMS+ZCR acoustic viseme analyzer emitting Rhubarb-compatible mouthCues JSON."""
    sr, data = wavfile.read(str(wav16))
    if data.ndim > 1:
        data = data.mean(axis=1)
    y = data.astype(np.float32)
    y = y / (float(np.max(np.abs(y))) + 1e-8)
    duration = len(y) / float(sr)

    hop_sec = 1.0 / 30.0
    hop = max(1, int(round(sr * hop_sec)))
    win = max(hop, int(round(sr * 0.05)))
    frames: list[str] = []

    for start_idx in range(0, len(y), hop):
        seg = y[start_idx : start_idx + win]
        if len(seg) < 16:
            frames.append("X")
            continue
        rms = float(np.sqrt(np.mean(seg * seg)))
        zcr = float(np.mean(np.abs(np.diff(np.signbit(seg)))))
        if rms < 0.035:
            frames.append("X")
        elif rms < 0.085:
            frames.append("B" if zcr > 0.08 else "A")
        elif rms < 0.17:
            frames.append("C" if zcr > 0.11 else "E")
        else:
            frames.append("D")

    smoothed = list(frames)
    for i in range(1, len(frames) - 1):
        if frames[i - 1] == frames[i + 1] and frames[i] != frames[i - 1]:
            smoothed[i] = frames[i - 1]

    cues: list[dict] = []
    if smoothed:
        cur_val, cur_start = smoothed[0], 0
        for idx, val in enumerate(smoothed[1:], start=1):
            if val != cur_val:
                cues.append({"start": round(cur_start * hop_sec, 3), "end": round(idx * hop_sec, 3), "value": cur_val})
                cur_val, cur_start = val, idx
        cues.append({"start": round(cur_start * hop_sec, 3), "end": round(duration, 3), "value": cur_val})

    return {"metadata": {"soundFile": wav16.name, "duration": round(duration, 4)}, "mouthCues": cues}


def normalize_and_analyze(src_audio: Path, out_dir: Path, seg_id: str, linear: bool = True) -> dict:
    """Trim silence, normalize loudness (-18 LUFS), write 44.1k + 16k WAVs, and emit mouthCues JSON."""
    out_dir.mkdir(parents=True, exist_ok=True)
    wav44 = out_dir / f"{seg_id}_44k.wav"
    wav16 = out_dir / f"{seg_id}_16k.wav"
    cues_json = out_dir / f"{seg_id}.json"

    trim_chain = (
        "highpass=f=65,"
        "silenceremove=start_periods=1:start_threshold=-45dB,areverse,"
        "silenceremove=start_periods=1:start_threshold=-45dB,areverse"
    )
    if linear:
        p1 = subprocess.run(
            [
                "ffmpeg", "-y", "-i", str(src_audio),
                "-af", f"{trim_chain},loudnorm=I=-18:TP=-2.0:LRA=11:print_format=json",
                "-f", "null", "-",
            ],
            capture_output=True, text=True, check=True,
        )
        m = re.search(r"\{[\s\S]*\}", p1.stderr)
        st = json.loads(m.group(0))
        af = (
            f"{trim_chain},loudnorm=I=-18:TP=-2.0:LRA=11:linear=true:"
            f"measured_I={st['input_i']}:measured_TP={st['input_tp']}:"
            f"measured_LRA={st['input_lra']}:measured_thresh={st['input_thresh']}:"
            f"offset={st['target_offset']}"
        )
    else:
        af = f"{trim_chain},dynaudnorm=f=150:g=5:m=10:p=0.9,loudnorm=I=-18:TP=-1.5:LRA=7"

    subprocess.check_call(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(src_audio), "-af", af, "-ar", "44100", "-ac", "1", str(wav44)]
    )
    subprocess.check_call(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav44), "-ar", "16000", "-ac", "1", str(wav16)]
    )
    duration_sec = round(ffprobe_duration(wav44), 4)
    cues = generate_mouth_cues_from_wav(wav16)
    cues_json.write_text(json.dumps(cues, indent=2))

    return {
        "id": seg_id,
        "wav16k": str(wav16),
        "wav44k": str(wav44),
        "cuesJson": str(cues_json),
        "durationSec": duration_sec,
    }


def main():
    ap = argparse.ArgumentParser(description="Batch-normalize raw TTS audio clips and emit manifest.json")
    ap.add_argument("--in-dir", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--linear", action="store_true", help="Use pure 2-pass linear loudnorm (recommended for Fish Audio)")
    args = ap.parse_args()

    in_dir, out_dir = Path(args.in_dir), Path(args.out_dir)
    files = sorted([p for p in in_dir.iterdir() if p.suffix.lower() in {".wav", ".mp3", ".m4a"}])
    segments = {}
    for f in files:
        info = normalize_and_analyze(f, out_dir, f.stem, linear=args.linear)
        segments[f.stem] = info
        print(f"OK {f.stem}: {info['durationSec']:.2f}s -> {info['wav44k']}")
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(json.dumps({"segments": segments}, indent=2))
    print(f"Wrote {manifest_path} ({len(segments)} segments)")


if __name__ == "__main__":
    main()
