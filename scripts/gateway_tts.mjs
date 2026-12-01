#!/usr/bin/env node
/**
 * Multi-Provider Voice-Cloning CLI
 *   - Vercel AI Gateway: fish-audio/s2.1-pro, mistral/voxtral-mini-tts-3
 *   - WaveSpeed AI: wavespeed-ai/qwen3-tts/voice-clone, wavespeed-ai/omnivoice/voice-clone,
 *                   minimax/voice-clone, minimax/speech-2.8-hd, minimax/speech-2.8-turbo (+ 2.6/02 tiers)
 *
 * Usage:
 *   node scripts/gateway_tts.mjs --mode=ab [--provider=gateway|wavespeed|all] --script=script.json --ref=voice.wav --out=audio/ab
 *   node scripts/gateway_tts.mjs --mode=ab --models=wavespeed-ai/qwen3-tts/voice-clone,wavespeed-ai/omnivoice/voice-clone --script=script.json --ref=voice.wav --out=audio/ab
 *   node scripts/gateway_tts.mjs --mode=clone --model=minimax/voice-clone --voice=MyVoice2026 --ref=voice.wav [--minimax-target=speech-2.8-hd]
 *   node scripts/gateway_tts.mjs --mode=all --model=minimax/speech-2.8-hd --voice=MyVoice2026 --script=script.json --out=audio/raw
 *   node scripts/gateway_tts.mjs --mode=one --id=s1_01 --model=wavespeed-ai/qwen3-tts/voice-clone --script=script.json --ref=voice.wav --out=audio/raw
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import dotenv from 'dotenv';
import * as aiPkg from 'ai';
import {gateway} from '@ai-sdk/gateway';

const WAVESPEED_API_BASE = 'https://api.wavespeed.ai/api/v3';
const GATEWAY_DEFAULT_MODELS = ['fish-audio/s2.1-pro', 'mistral/voxtral-mini-tts-3'];
const WAVESPEED_ZERO_SHOT_MODELS = [
  'wavespeed-ai/qwen3-tts/voice-clone',
  'wavespeed-ai/omnivoice/voice-clone',
];

function parseArgs(argv) {
  const out = {};
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') {
      out.help = true;
      continue;
    }
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    if (eq === -1) out[raw.slice(2)] = true;
    else out[raw.slice(2, eq)] = raw.slice(eq + 1);
  }
  return out;
}

function loadEnvKeys(envPath) {
  const candidates = [
    envPath,
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '.env'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      dotenv.config({path: p, quiet: true});
    }
  }
  return {
    gatewayKey: process.env.AI_GATEWAY_API_KEY || '',
    wavespeedKey: process.env.WAVESPEED_API_KEY || '',
  };
}

function providerOf(modelId, fallbackProvider = 'gateway') {
  if (modelId.startsWith('fish-audio/') || modelId.startsWith('mistral/')) return 'gateway';
  if (modelId.startsWith('wavespeed-ai/') || modelId.startsWith('minimax/')) return 'wavespeed';
  return fallbackProvider === 'wavespeed' ? 'wavespeed' : 'gateway';
}

function modelTag(modelId) {
  if (modelId.startsWith('fish-audio/')) return 'fish';
  if (modelId.startsWith('mistral/')) return 'voxtral';
  if (modelId.includes('qwen3-tts')) return 'qwen3';
  if (modelId.includes('omnivoice')) return 'omnivoice';
  if (modelId.startsWith('minimax/')) {
    return modelId.replace('minimax/', 'minimax_').replace(/[^a-zA-Z0-9]+/g, '_');
  }
  return modelId.replace(/[^a-zA-Z0-9]+/g, '_');
}

function modelNeedsRef(modelId, voiceId) {
  if (modelId === 'minimax/voice-clone') return true;
  if (modelId.startsWith('minimax/speech-')) return false;
  if (modelId.startsWith('wavespeed-ai/') && modelId.includes('voice-clone')) return true;
  if (modelId.startsWith('mistral/')) return true;
  if (modelId.startsWith('fish-audio/')) return !voiceId;
  return true;
}

function defaultExtForModel(modelId, formatArg) {
  if (formatArg) return formatArg.replace(/^\./, '');
  if (modelId.startsWith('fish-audio/')) return 'wav';
  if (modelId.startsWith('mistral/')) return 'mp3';
  if (modelId.startsWith('minimax/speech-')) return 'wav';
  return 'wav';
}

function validateMinimaxVoiceId(voiceId) {
  if (!voiceId) {
    throw new Error('minimax/voice-clone requires --voice=<custom_voice_id> (or --custom-voice-id=...)');
  }
  const ok = /^[A-Za-z](?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{7,}$/.test(voiceId);
  if (!ok) {
    throw new Error(
      `Invalid MiniMax custom_voice_id "${voiceId}": must be at least 8 chars, start with a letter, and contain both letters and numbers (e.g., MyVoice2026).`,
    );
  }
}

function compressReference(refPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-tts-'));
  const mp3Path = path.join(tmpDir, 'ref_compact.mp3');
  // Trim silence, level flat to -18 LUFS so cloning models do not imitate reference volume fade-down,
  // and encode crisp 24kHz mono 64kbps MP3 (<=10s ~= 80KB -> ~107KB base64, safely under 256 KiB gateway limit).
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-i', refPath,
    '-t', '10',
    '-af', 'silenceremove=start_periods=1:start_threshold=-45dB,dynaudnorm=f=150:g=5:m=10:p=0.9,loudnorm=I=-18:TP=-1.5:LRA=7',
    '-ar', '24000', '-ac', '1', '-b:a', '64k',
    mp3Path,
  ]);
  const buf = fs.readFileSync(mp3Path);
  fs.rmSync(tmpDir, {recursive: true, force: true});
  const b64 = buf.toString('base64');
  return {buf, b64, dataUri: `data:audio/mpeg;base64,${b64}`, rawBytes: buf.length};
}

function buildGatewayProviderOptions(modelId, ref, refText, voiceId) {
  if (modelId.startsWith('fish-audio/')) {
    const base = voiceId
      ? {referenceId: voiceId}
      : {references: [{audio: ref.b64, text: refText}]};
    return {
      fishAudio: {
        ...base,
        latency: 'normal',
        temperature: 0.55,
        topP: 0.75,
        repetitionPenalty: 1.1,
        volume: -2,
        normalizeLoudness: false,
      },
    };
  }
  if (modelId.startsWith('mistral/')) {
    return {mistral: {refAudio: ref.b64}};
  }
  return {};
}

async function synthesizeGatewayOne({modelId, text, ref, refText, voiceId, outFile}) {
  const generateSpeech = aiPkg.generateSpeech ?? aiPkg.experimental_generateSpeech;
  if (!generateSpeech) throw new Error('generateSpeech export not found in ai package');
  const isFish = modelId.startsWith('fish-audio/');
  const params = {
    model: gateway.speechModel(modelId),
    text,
    outputFormat: isFish ? 'wav' : 'mp3',
    providerOptions: buildGatewayProviderOptions(modelId, ref, refText, voiceId),
  };
  if (voiceId && isFish) params.voice = voiceId;
  const res = await generateSpeech(params);
  fs.mkdirSync(path.dirname(outFile), {recursive: true});
  fs.writeFileSync(outFile, Buffer.from(res.audio.uint8Array));
  return outFile;
}

async function uploadWaveSpeedMedia(apiKey, audioBuf, filename = 'reference.mp3') {
  const form = new FormData();
  form.append('file', new Blob([audioBuf], {type: 'audio/mpeg'}), filename);
  const res = await fetch(`${WAVESPEED_API_BASE}/media/upload/binary`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${apiKey}`},
    body: form,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`WaveSpeed media upload failed (${res.status}): ${text.slice(0, 400)}`);
  }
  const json = JSON.parse(text);
  const url = json?.data?.download_url || json?.download_url;
  if (!url) {
    throw new Error(`WaveSpeed media upload response missing download_url: ${text.slice(0, 400)}`);
  }
  return url;
}

const LANGUAGE_ALIASES = {
  auto: 'auto',
  en: 'English',
  ko: 'Korean',
  ja: 'Japanese',
  zh: 'Chinese',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  ru: 'Russian',
};

function normalizeWaveSpeedLanguage(lang) {
  if (!lang) return 'auto';
  const key = String(lang).trim().toLowerCase();
  return LANGUAGE_ALIASES[key] || String(lang).trim();
}

function buildWaveSpeedPayload({modelId, text, refUrl, refText, voiceId, language, speed, format, minimaxTarget}) {
  const normLang = normalizeWaveSpeedLanguage(language);
  if (modelId === 'minimax/voice-clone') {
    validateMinimaxVoiceId(voiceId);
    const body = {
      audio: refUrl,
      custom_voice_id: voiceId,
      model: minimaxTarget || 'speech-2.8-hd',
      need_noise_reduction: false,
      need_volume_normalization: false,
    };
    if (text) body.text = text;
    if (language && normLang !== 'auto') body.language_boost = normLang;
    return body;
  }

  if (modelId.startsWith('minimax/speech-')) {
    if (!voiceId) {
      throw new Error(`${modelId} requires --voice=<custom_voice_id> (create one first with --mode=clone --model=minimax/voice-clone)`);
    }
    const body = {
      text,
      voice_id: voiceId,
      speed: speed ? Number(speed) : 1.0,
      volume: 1.0,
      pitch: 0,
      emotion: 'auto',
      format: format || 'wav',
    };
    if (language && normLang !== 'auto') body.language_boost = normLang;
    return body;
  }

  if (modelId.includes('qwen3-tts')) {
    const body = {
      audio: refUrl,
      text,
      language: normLang,
    };
    if (refText) body.reference_text = refText;
    return body;
  }

  if (modelId.includes('omnivoice')) {
    const body = {
      audio: refUrl,
      text,
    };
    if (refText) body.reference_text = refText;
    if (speed) body.speed = Number(speed);
    return body;
  }

  // Generic WaveSpeed voice-clone fallback
  const body = {text};
  if (refUrl) body.audio = refUrl;
  if (refText) body.reference_text = refText;
  if (voiceId) body.voice_id = voiceId;
  return body;
}

async function runWaveSpeedPrediction(apiKey, modelId, payload) {
  const submitRes = await fetch(`${WAVESPEED_API_BASE}/${modelId}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({...payload, enable_sync_mode: true}),
  });
  const submitText = await submitRes.text();
  if (!submitRes.ok) {
    throw new Error(`WaveSpeed ${modelId} failed (${submitRes.status}): ${submitText.slice(0, 500)}`);
  }
  const submitJson = JSON.parse(submitText);
  let data = submitJson?.data ?? submitJson;

  if (data?.status === 'completed' || (Array.isArray(data?.outputs) && data.outputs.length > 0)) {
    return data;
  }
  if (data?.status === 'failed') {
    throw new Error(`WaveSpeed ${modelId} failed: ${data.error || submitText.slice(0, 400)}`);
  }

  const predId = data?.id;
  if (!predId) {
    return data;
  }

  const pollUrl = data?.urls?.get || `${WAVESPEED_API_BASE}/predictions/${predId}/result`;
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    const pollRes = await fetch(pollUrl, {
      headers: {Authorization: `Bearer ${apiKey}`},
    });
    const pollText = await pollRes.text();
    if (!pollRes.ok) {
      throw new Error(`WaveSpeed poll ${predId} failed (${pollRes.status}): ${pollText.slice(0, 400)}`);
    }
    const pollJson = JSON.parse(pollText);
    data = pollJson?.data ?? pollJson;
    if (data?.status === 'completed') return data;
    if (data?.status === 'failed') {
      throw new Error(`WaveSpeed ${modelId} failed: ${data.error || pollText.slice(0, 400)}`);
    }
  }
  throw new Error(`WaveSpeed ${modelId} timed out waiting for prediction ${predId}`);
}

async function downloadAudio(url, outFile) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download audio (${res.status}) from ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(outFile), {recursive: true});
  fs.writeFileSync(outFile, buf);
  return outFile;
}

function inferExtFromUrl(url, fallbackExt) {
  try {
    const ext = path.extname(new URL(url).pathname).replace(/^\./, '').toLowerCase();
    if (['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac'].includes(ext)) return ext;
  } catch {
    // ignore invalid URL
  }
  return fallbackExt;
}

async function synthesizeWaveSpeedOne({
  apiKey,
  modelId,
  text,
  refUrl,
  refText,
  voiceId,
  language,
  speed,
  format,
  outDir,
  baseName,
}) {
  const payload = buildWaveSpeedPayload({
    modelId,
    text,
    refUrl,
    refText,
    voiceId,
    language,
    speed,
    format,
  });
  const data = await runWaveSpeedPrediction(apiKey, modelId, payload);
  const audioUrl = Array.isArray(data?.outputs) ? data.outputs[0] : data?.output || data?.audio_url;
  if (!audioUrl) {
    throw new Error(`WaveSpeed ${modelId} completed with no output URL: ${JSON.stringify(data).slice(0, 400)}`);
  }
  const ext = inferExtFromUrl(audioUrl, defaultExtForModel(modelId, format));
  const outFile = path.join(outDir, `${baseName}.${ext}`);
  await downloadAudio(audioUrl, outFile);
  return outFile;
}

function resolveModels({args, mode, gatewayKey, wavespeedKey, voiceId}) {
  const rawList = args.models || args.model;
  if (rawList) {
    return String(rawList)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (mode === 'clone') {
    return ['minimax/voice-clone'];
  }
  let provider = (args.provider || 'auto').toLowerCase();
  if (provider === 'auto') {
    if (gatewayKey && wavespeedKey) provider = 'all';
    else if (wavespeedKey) provider = 'wavespeed';
    else provider = 'gateway';
  }
  const list = [];
  if (provider === 'gateway' || provider === 'all') {
    list.push(...GATEWAY_DEFAULT_MODELS);
  }
  if (provider === 'wavespeed' || provider === 'all') {
    list.push(...WAVESPEED_ZERO_SHOT_MODELS);
    if (voiceId) list.push('minimax/speech-2.8-hd');
  }
  if (list.length === 0) {
    throw new Error(`Unknown --provider="${args.provider}". Expected gateway, wavespeed, all, or auto.`);
  }
  return list;
}

function printHelp() {
  console.log(`Usage:
  node scripts/gateway_tts.mjs --mode=ab|all|one|clone [options]

Options:
  --mode=ab|all|one|clone       Operation mode (default: ab)
  --provider=gateway|wavespeed|all|auto
                                Provider(s) for --mode=ab when --model/--models is omitted (default: auto)
  --model=<id>                  Model ID (or comma-separated list for --mode=ab)
  --models=<id1,id2,...>        Comma-separated list of model IDs for --mode=ab
  --script=<script.json>        Narration script JSON (required for ab, all, one)
  --ref=<audio>                 Reference voice clip (8-10s; auto-leveled to -18 LUFS 24kHz mono)
  --ref-text="..."              Transcript of reference clip (improves zero-shot cloning)
  --voice=<id>                  Fish Audio Model ID or MiniMax custom_voice_id (alias: --custom-voice-id)
  --minimax-target=<model>      Target MiniMax model for --mode=clone (default: speech-2.8-hd)
  --language=<code|name>        Language hint for Qwen3 ("auto","en","ko",...) or MiniMax language_boost
  --speed=<float>               Speaking speed multiplier for OmniVoice / MiniMax (e.g., 1.0)
  --format=<wav|mp3>            Output audio format for MiniMax speech (default: wav)
  --id=<segId>                  Segment ID for --mode=one
  --out=<dir>                   Output directory (default: audio/out)
  --env=<path>                  Path to .env file (default: .env.local, .env)
  --dry-run                     Validate inputs & print planned requests without calling APIs

Supported Models:
  Vercel AI Gateway (AI_GATEWAY_API_KEY):
    - fish-audio/s2.1-pro
    - mistral/voxtral-mini-tts-3
  WaveSpeed AI (WAVESPEED_API_KEY):
    - wavespeed-ai/qwen3-tts/voice-clone
    - wavespeed-ai/omnivoice/voice-clone
    - minimax/voice-clone          (--mode=clone; $1.60 one-time per custom_voice_id)
    - minimax/speech-2.8-hd        (requires --voice=<custom_voice_id>)
    - minimax/speech-2.8-turbo     (requires --voice=<custom_voice_id>)`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const {gatewayKey, wavespeedKey} = loadEnvKeys(args.env);
  const redact = (msg) => {
    let s = String(msg ?? '');
    for (const k of [gatewayKey, wavespeedKey]) {
      if (k && k.length >= 6) s = s.split(k).join('[REDACTED]');
    }
    return s;
  };

  try {
    const mode = args.mode || 'ab';
    const refPath = args.ref;
    const refText = args['ref-text'] || '';
    const voiceId = args.voice || args['custom-voice-id'] || '';
    const language = args.language || '';
    const speed = args.speed || '';
    const format = args.format || '';
    const minimaxTarget = args['minimax-target'] || 'speech-2.8-hd';
    const outDir = path.resolve(args.out || 'audio/out');
    const dryRun = Boolean(args['dry-run']);

    const models = resolveModels({args, mode, gatewayKey, wavespeedKey, voiceId});
    const providersUsed = new Set(models.map((m) => providerOf(m, args.provider)));

    if (!dryRun) {
      if (providersUsed.has('gateway') && !gatewayKey) {
        throw new Error('AI_GATEWAY_API_KEY is not set in environment or .env.local');
      }
      if (providersUsed.has('wavespeed') && !wavespeedKey) {
        throw new Error('WAVESPEED_API_KEY is not set in environment or .env.local');
      }
    }

    const needsRef = models.some((m) => modelNeedsRef(m, voiceId));
    if (needsRef && (!refPath || !fs.existsSync(refPath))) {
      throw new Error(`Missing or unreadable --ref audio file: ${refPath}`);
    }

    // Mode: clone (MiniMax persistent voice clone on WaveSpeed AI)
    if (mode === 'clone') {
      const modelId = models[0] || 'minimax/voice-clone';
      validateMinimaxVoiceId(voiceId);
      const ref = compressReference(refPath);
      const previewText = args.text || '';
      const previewPayload = buildWaveSpeedPayload({
        modelId,
        text: previewText,
        refUrl: '<uploaded_media_url>',
        voiceId,
        language,
        minimaxTarget,
      });
      if (dryRun) {
        console.log(
          JSON.stringify(
            {
              mode,
              provider: 'wavespeed',
              model: modelId,
              estimatedCostUsd: 1.6,
              note: 'MiniMax custom_voice_id must be used at least once within 7 days to persist.',
              refBytes: ref.rawBytes,
              payload: previewPayload,
            },
            null,
            2,
          ),
        );
        return;
      }
      const refUrl = await uploadWaveSpeedMedia(wavespeedKey, ref.buf, 'reference.mp3');
      const payload = buildWaveSpeedPayload({
        modelId,
        text: previewText,
        refUrl,
        voiceId,
        language,
        minimaxTarget,
      });
      const data = await runWaveSpeedPrediction(wavespeedKey, modelId, payload);
      const out = {
        custom_voice_id: voiceId,
        model: minimaxTarget,
        status: data?.status || 'completed',
        outputs: data?.outputs || [],
      };
      if (Array.isArray(data?.outputs) && data.outputs[0]) {
        const ext = inferExtFromUrl(data.outputs[0], 'mp3');
        const previewPath = path.join(outDir, `clone_preview_${voiceId}.${ext}`);
        await downloadAudio(data.outputs[0], previewPath);
        out.previewFile = previewPath;
      }
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    const scriptPath = path.resolve(args.script || 'script.json');
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`Missing --script file: ${scriptPath}`);
    }
    const script = JSON.parse(fs.readFileSync(scriptPath, 'utf8'));
    const allSegs = script.slides.flatMap((s) => s.segments);
    if (allSegs.length === 0) {
      throw new Error(`No segments found in ${scriptPath}`);
    }

    const ref = needsRef ? compressReference(refPath) : null;

    const abPrompts = [
      {id: 'opening', text: allSegs[0].ttsText ?? allSegs[0].text},
      {
        id: 'terms',
        text: (allSegs.find((s) => s.id === 'terms_test') ?? allSegs[Math.min(1, allSegs.length - 1)]).text,
      },
    ];

    // Check Vercel AI Gateway 200 KiB safety budget for any gateway models
    const payloadChecks = {};
    for (const modelId of models) {
      if (providerOf(modelId, args.provider) === 'gateway') {
        const samplePayload = JSON.stringify({
          model: modelId,
          text: abPrompts[0].text,
          providerOptions: buildGatewayProviderOptions(modelId, ref || {b64: ''}, refText, voiceId),
        });
        const payloadBytes = Buffer.byteLength(samplePayload, 'utf8');
        if (payloadBytes >= 200 * 1024) {
          throw new Error(`Serialized gateway payload for ${modelId} (${payloadBytes} bytes) exceeds 200 KiB safety budget`);
        }
        payloadChecks[modelId] = {provider: 'gateway', payloadBytes};
      } else {
        // Validate WaveSpeed payload shape upfront (e.g., MiniMax voice_id requirement)
        const wsSample = buildWaveSpeedPayload({
          modelId,
          text: abPrompts[0].text,
          refUrl: ref ? '<uploaded_media_url>' : undefined,
          refText,
          voiceId,
          language,
          speed,
          format,
        });
        payloadChecks[modelId] = {provider: 'wavespeed', sampleKeys: Object.keys(wsSample)};
      }
    }

    if (dryRun) {
      const targets =
        mode === 'ab'
          ? abPrompts.map((p) => p.id)
          : mode === 'one'
            ? allSegs.filter((s) => s.id === args.id).map((s) => s.id)
            : allSegs.map((s) => s.id);
      console.log(
        JSON.stringify(
          {
            mode,
            providers: [...providersUsed],
            models,
            refBytes: ref ? ref.rawBytes : 0,
            payloadChecks,
            targets,
          },
          null,
          2,
        ),
      );
      return;
    }

    fs.mkdirSync(outDir, {recursive: true});

    // Upload reference audio to WaveSpeed once per run if any WaveSpeed zero-shot model needs it
    let waveSpeedRefUrl = '';
    const needsWaveSpeedUpload = models.some(
      (m) => providerOf(m, args.provider) === 'wavespeed' && modelNeedsRef(m, voiceId),
    );
    if (needsWaveSpeedUpload) {
      waveSpeedRefUrl = await uploadWaveSpeedMedia(wavespeedKey, ref.buf, 'reference.mp3');
    }

    if (mode === 'ab') {
      for (const modelId of models) {
        const prov = providerOf(modelId, args.provider);
        const tag = modelTag(modelId);
        for (const p of abPrompts) {
          if (prov === 'gateway') {
            const ext = defaultExtForModel(modelId);
            const outFile = path.join(outDir, `${tag}_${p.id}.${ext}`);
            await synthesizeGatewayOne({modelId, text: p.text, ref, refText, voiceId, outFile});
            console.log(`OK [gateway] ${modelId} -> ${outFile}`);
          } else {
            const outFile = await synthesizeWaveSpeedOne({
              apiKey: wavespeedKey,
              modelId,
              text: p.text,
              refUrl: waveSpeedRefUrl,
              refText,
              voiceId,
              language,
              speed,
              format,
              outDir,
              baseName: `${tag}_${p.id}`,
            });
            console.log(`OK [wavespeed] ${modelId} -> ${outFile}`);
          }
        }
      }
      return;
    }

    if (models.length !== 1) {
      throw new Error(`--mode=${mode} requires exactly one --model=<id> (got ${models.length})`);
    }
    const modelId = models[0];
    const prov = providerOf(modelId, args.provider);
    const targets = mode === 'one' ? allSegs.filter((s) => s.id === args.id) : allSegs;
    if (targets.length === 0) throw new Error(`No matching segments for mode=${mode} id=${args.id}`);

    for (const seg of targets) {
      const segText = seg.ttsText ?? seg.text;
      if (prov === 'gateway') {
        const ext = defaultExtForModel(modelId);
        const outFile = path.join(outDir, `${seg.id}.${ext}`);
        await synthesizeGatewayOne({modelId, text: segText, ref, refText, voiceId, outFile});
        console.log(`OK [gateway] ${seg.id} -> ${outFile}`);
      } else {
        const outFile = await synthesizeWaveSpeedOne({
          apiKey: wavespeedKey,
          modelId,
          text: segText,
          refUrl: waveSpeedRefUrl,
          refText,
          voiceId,
          language,
          speed,
          format,
          outDir,
          baseName: seg.id,
        });
        console.log(`OK [wavespeed] ${seg.id} -> ${outFile}`);
      }
    }
  } catch (err) {
    console.error(redact(err?.message || err));
    process.exit(1);
  }
}

main();
