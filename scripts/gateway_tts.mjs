#!/usr/bin/env node
/**
 * Vercel AI Gateway Voice-Cloning CLI (fish-audio/s2.1-pro & mistral/voxtral-mini-tts-3).
 *
 * Usage:
 *   node scripts/gateway_tts.mjs --mode=ab --script=script.json --ref=voice.wav --ref-text="..." --out=audio/ab
 *   node scripts/gateway_tts.mjs --mode=all --model=fish-audio/s2.1-pro --voice=<ID> --script=script.json --ref=voice.wav --out=audio/raw
 *   node scripts/gateway_tts.mjs --mode=one --id=s1_01 --model=mistral/voxtral-mini-tts-3 --script=script.json --ref=voice.wav --out=audio/raw
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import dotenv from 'dotenv';
import * as aiPkg from 'ai';
import {gateway} from '@ai-sdk/gateway';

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

function loadEnvKey(envPath) {
  if (process.env.AI_GATEWAY_API_KEY) return process.env.AI_GATEWAY_API_KEY;
  const candidates = [envPath, path.resolve(process.cwd(), '.env.local'), path.resolve(process.cwd(), '.env')].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      dotenv.config({path: p, quiet: true});
      if (process.env.AI_GATEWAY_API_KEY) return process.env.AI_GATEWAY_API_KEY;
    }
  }
  return '';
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
  return {b64, dataUri: `data:audio/mpeg;base64,${b64}`, rawBytes: buf.length};
}

function buildProviderOptions(modelId, ref, refText, voiceId) {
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

async function synthesizeOne({modelId, text, ref, refText, voiceId, outFile}) {
  const generateSpeech = aiPkg.generateSpeech ?? aiPkg.experimental_generateSpeech;
  if (!generateSpeech) throw new Error('generateSpeech export not found in ai package');
  const isFish = modelId.startsWith('fish-audio/');
  const params = {
    model: gateway.speechModel(modelId),
    text,
    outputFormat: isFish ? 'wav' : 'mp3',
    providerOptions: buildProviderOptions(modelId, ref, refText, voiceId),
  };
  if (voiceId && isFish) params.voice = voiceId;
  const res = await generateSpeech(params);
  fs.mkdirSync(path.dirname(outFile), {recursive: true});
  fs.writeFileSync(outFile, Buffer.from(res.audio.uint8Array));
  return outFile;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`Usage: node gateway_tts.mjs --mode=ab|all|one --script=<script.json> --ref=<audio> [--ref-text="..."] [--model=<id>] [--voice=<fishModelId>] [--id=<segId>] [--out=<dir>] [--env=<.env.local>] [--dry-run]`);
    return;
  }

  const apiKey = loadEnvKey(args.env);
  const redact = (msg) => {
    let s = String(msg ?? '');
    if (apiKey && apiKey.length >= 6) s = s.split(apiKey).join('[REDACTED]');
    return s;
  };

  try {
    const mode = args.mode || 'ab';
    const refPath = args.ref;
    const refText = args['ref-text'] || '';
    const voiceId = args.voice || '';
    const scriptPath = path.resolve(args.script || 'script.json');
    const outDir = path.resolve(args.out || 'audio/out');
    const dryRun = Boolean(args['dry-run']);

    if (!refPath || !fs.existsSync(refPath)) {
      throw new Error(`Missing or unreadable --ref audio file: ${refPath}`);
    }
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`Missing --script file: ${scriptPath}`);
    }
    if (!apiKey) {
      throw new Error('AI_GATEWAY_API_KEY is not set in environment or .env.local');
    }

    const ref = compressReference(refPath);
    const script = JSON.parse(fs.readFileSync(scriptPath, 'utf8'));
    const allSegs = script.slides.flatMap((s) => s.segments);

    const abModels = args.model ? [args.model] : ['fish-audio/s2.1-pro', 'mistral/voxtral-mini-tts-3'];
    const abPrompts = [
      {id: 'opening', text: allSegs[0].ttsText ?? allSegs[0].text},
      {
        id: 'terms',
        text: (allSegs.find((s) => s.id === 'terms_test') ?? allSegs[Math.min(1, allSegs.length - 1)]).text,
      },
    ];

    const samplePayload = JSON.stringify({
      model: abModels[0],
      text: abPrompts[0].text,
      providerOptions: buildProviderOptions(abModels[0], ref, refText, voiceId),
    });
    const payloadBytes = Buffer.byteLength(samplePayload, 'utf8');
    if (payloadBytes >= 200 * 1024) {
      throw new Error(`Serialized payload ${payloadBytes} bytes exceeds 200 KiB safety budget`);
    }

    if (dryRun) {
      console.log(JSON.stringify({mode, models: abModels, payloadBytes, prompts: abPrompts.map((p) => p.id)}));
      return;
    }

    fs.mkdirSync(outDir, {recursive: true});

    if (mode === 'ab') {
      for (const modelId of abModels) {
        const tag = modelId.startsWith('fish') ? 'fish' : 'voxtral';
        const ext = modelId.startsWith('fish') ? 'wav' : 'mp3';
        for (const p of abPrompts) {
          const outFile = path.join(outDir, `${tag}_${p.id}.${ext}`);
          await synthesizeOne({modelId, text: p.text, ref, refText, voiceId, outFile});
          console.log(`OK ${modelId} -> ${outFile}`);
        }
      }
      return;
    }

    const modelId = args.model;
    if (!modelId) throw new Error('--model is required for --mode=all or --mode=one');
    const targets = mode === 'one' ? allSegs.filter((s) => s.id === args.id) : allSegs;
    if (targets.length === 0) throw new Error(`No matching segments for mode=${mode} id=${args.id}`);

    const ext = modelId.startsWith('fish-audio/') ? 'wav' : 'mp3';
    for (const seg of targets) {
      const outFile = path.join(outDir, `${seg.id}.${ext}`);
      await synthesizeOne({modelId, text: seg.ttsText ?? seg.text, ref, refText, voiceId, outFile});
      console.log(`OK ${seg.id} -> ${outFile}`);
    }
  } catch (err) {
    console.error(redact(err?.message || err));
    process.exit(1);
  }
}

main();
