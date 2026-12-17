#!/usr/bin/env node
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, dirname, resolve } from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';

const run = promisify(execFile);
const API = 'https://generativelanguage.googleapis.com/v1beta';
const MODEL = process.env.NANOBANANA_MODEL || 'gemini-nano-banana-3';
const USES_INTERACTIONS = /nano-banana/.test(MODEL);
const INTERACTIONS_REVISION = '2026-05-20';
const IMAGE_SIZE = process.env.NANOBANANA_IMAGE_SIZE ?? '2K';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

function apiKey() {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) {
    console.error('Set GEMINI_API_KEY (https://aistudio.google.com/apikey).');
    process.exit(1);
  }
  return key;
}

async function listImageModels() {
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { 'x-goog-api-key': apiKey() } });
  const body = await res.json();
  for (const m of body.models ?? []) {
    if (/image|banana/i.test(`${m.name} ${m.displayName}`)) console.log(`${m.name.replace('models/', '')}\t${m.displayName ?? ''}`);
  }
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function findImageData(node) {
  if (!node || typeof node !== 'object') return null;
  const mime = node.mime_type ?? node.mimeType ?? '';
  if (typeof node.data === 'string' && node.data.length > 1000 && (!mime || mime.startsWith('image/'))) return node.data;
  for (const value of Object.values(node)) {
    const found = findImageData(value);
    if (found) return found;
  }
  return null;
}

async function callInteractions(parts, aspectRatio, transparent) {
  const input = parts.map((part) =>
    part.text !== undefined
      ? { type: 'text', text: part.text }
      : { type: 'image', data: part.inlineData.data, mime_type: part.inlineData.mimeType },
  );
  const res = await fetch(`${API}/interactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey(), 'Api-Revision': INTERACTIONS_REVISION },
    body: JSON.stringify({
      model: MODEL,
      input,
      response_format: {
        type: 'image',
        image_size: IMAGE_SIZE || '2K',
        aspect_ratio: aspectRatio,
        background: transparent ? 'transparent' : 'opaque',
        mime_type: 'image/png',
      },
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${body?.error?.message ?? res.statusText}`);
  const data = findImageData(body);
  if (!data) throw new Error(`No image returned: ${JSON.stringify(body).slice(0, 600)}`);
  return Buffer.from(data, 'base64');
}

async function callModel(parts, aspectRatio, withSize = true) {
  const imageConfig = { aspectRatio };
  if (withSize && IMAGE_SIZE) imageConfig.imageSize = IMAGE_SIZE;
  const res = await fetch(`${API}/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey() },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig },
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = body?.error?.message ?? res.statusText;
    if (withSize && /imageSize|image_size/i.test(message)) return callModel(parts, aspectRatio, false);
    throw new Error(`${res.status} ${message}`);
  }
  const image = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData || p.inline_data);
  if (!image) throw new Error(`No image returned: ${JSON.stringify(body).slice(0, 400)}`);
  const data = image.inlineData ?? image.inline_data;
  return Buffer.from(data.data, 'base64');
}

const inlineImage = (buffer, mimeType = 'image/png') => ({ inlineData: { mimeType, data: buffer.toString('base64') } });

async function toPng(buffer, path) {
  const raw = `${path}.src`;
  await writeFile(raw, buffer);
  await run('sips', ['-s', 'format', 'png', raw, '--out', path]);
  return readFile(path);
}

function decodePng(buffer) {
  let pos = 8;
  let width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0;
  const idat = [];
  while (pos < buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('latin1', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + length;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG (depth ${bitDepth}, type ${colorType}, interlace ${interlace})`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(width * height * 3);
  const alpha = Buffer.alloc(width * height, 255);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = (line[x] + add) & 255;
    }
    for (let x = 0; x < width; x++) {
      out[(y * width + x) * 3] = line[x * channels];
      out[(y * width + x) * 3 + 1] = line[x * channels + 1];
      out[(y * width + x) * 3 + 2] = line[x * channels + 2];
      if (channels === 4) alpha[y * width + x] = line[x * channels + 3];
    }
    prev = line;
  }
  return { width, height, rgb: out, alpha };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
  return Buffer.concat([head, data, crc]);
}

function encodeRgbaPng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function differenceMatte(onWhite, onBlack) {
  if (onWhite.width !== onBlack.width || onWhite.height !== onBlack.height) {
    throw new Error('White and black renders differ in size; rerun this layer.');
  }
  const { width, height } = onWhite;
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    let spread = 0;
    for (let ch = 0; ch < 3; ch++) spread += onWhite.rgb[i * 3 + ch] - onBlack.rgb[i * 3 + ch];
    let alpha = 1 - spread / 3 / 255;
    if (alpha < 0.03) alpha = 0;
    if (alpha > 0.97) alpha = 1;
    for (let ch = 0; ch < 3; ch++) {
      const color = alpha > 0 ? onBlack.rgb[i * 3 + ch] / alpha : 0;
      rgba[i * 4 + ch] = Math.max(0, Math.min(255, Math.round(color)));
    }
    rgba[i * 4 + 3] = Math.round(alpha * 255);
  }
  return encodeRgbaPng(width, height, rgba);
}

const WHITE_STAGE =
  'Isolated on a perfectly flat, pure white #FFFFFF background that fills the whole frame. No floor, no horizon, no gradient, no vignette, no text, no logos, no watermark. The whole object is fully in frame with generous margin on every side.';

const TRANSPARENT_STAGE =
  'Isolated object on a fully transparent background, with a soft, realistic contact shadow kept as semi-transparent shadow. No floor, no backdrop, no text, no logos, no watermark. The whole object is fully in frame with generous margin on every side.';

const BLACK_SWAP =
  'Edit this image: change only the background from pure white to pure black #000000. The object must stay pixel-identical: same position, size, framing, lighting, colors, reflections and transparency. Do not add, remove, move or re-render anything. Any shadow or glow simply sits on black now.';

async function renderLayer(layer, manifest, cacheDir, outDir) {
  const style = manifest.style ? `${manifest.style}\n\n` : '';
  const white = join(cacheDir, `${layer.id}.white.png`);
  const black = join(cacheDir, `${layer.id}.black.png`);
  const plain = join(cacheDir, `${layer.id}.png`);
  const force = flag('--force');
  const parts = [];
  if (layer.reference) {
    const referencePath = join(dirname(cacheDir), layer.reference.path);
    const mimeType = /\.jpe?g$/i.test(referencePath) ? 'image/jpeg' : 'image/png';
    parts.push(inlineImage(await readFile(referencePath), mimeType));
    parts.push({ text: layer.reference.note });
  }
  if (layer.styleRef) {
    const candidates = [`${layer.styleRef}.rgba.png`, `${layer.styleRef}.white.png`].map((name) => join(cacheDir, name));
    let refPath = null;
    for (const candidate of candidates) if (!refPath && (await exists(candidate))) refPath = candidate;
    if (refPath) {
      parts.push(inlineImage(await readFile(refPath)));
      parts.push({ text: 'Reference image above: match its material, lighting, camera and rendering style exactly. Do not copy its object.' });
    }
  }

  if (layer.matte && USES_INTERACTIONS) {
    const matted = join(cacheDir, `${layer.id}.rgba.png`);
    if (force || !(await exists(matted))) {
      console.log(`  ${layer.id}: rendering with transparent background`);
      const png = await toPng(await callInteractions([...parts, { text: `${style}${layer.prompt}\n\n${TRANSPARENT_STAGE}` }], layer.aspect ?? '1:1', true), matted);
      if (png[25] !== 6) throw new Error('Model returned no alpha channel; rerun with NANOBANANA_MODEL=gemini-3-pro-image');
    }
    return encodeWebp(matted, join(outDir, `${layer.id}.webp`), layer.width ?? 1000, true);
  }

  if (layer.matte) {
    if (force || !(await exists(white))) {
      console.log(`  ${layer.id}: rendering on white`);
      await toPng(await callModel([...parts, { text: `${style}${layer.prompt}\n\n${WHITE_STAGE}` }], layer.aspect ?? '1:1'), white);
    }
    if (force || !(await exists(black))) {
      console.log(`  ${layer.id}: swapping background to black`);
      await toPng(await callModel([inlineImage(await readFile(white)), { text: BLACK_SWAP }], layer.aspect ?? '1:1'), black);
    }
    const matted = join(cacheDir, `${layer.id}.rgba.png`);
    await writeFile(matted, differenceMatte(decodePng(await readFile(white)), decodePng(await readFile(black))));
    return encodeWebp(matted, join(outDir, `${layer.id}.webp`), layer.width ?? 1000, true);
  }

  if (force || !(await exists(plain))) {
    console.log(`  ${layer.id}: rendering`);
    const prompt = [...parts, { text: `${style}${layer.prompt}` }];
    const aspect = layer.aspect ?? '16:9';
    await toPng(USES_INTERACTIONS ? await callInteractions(prompt, aspect, false) : await callModel(prompt, aspect), plain);
  }
  return encodeWebp(plain, join(outDir, `${layer.id}.webp`), layer.width ?? 2400, false);
}

function visibleBounds({ width, height, alpha }) {
  const columns = new Uint32Array(width);
  const rows = new Uint32Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x] <= 24) continue;
      columns[x]++;
      rows[y]++;
    }
  }
  const span = (counts, minimum) => {
    let first = counts.findIndex((n) => n >= minimum);
    let last = counts.length - 1;
    while (last > first && counts[last] < minimum) last--;
    return first < 0 ? null : [first, last];
  };
  const xs = span(columns, Math.ceil(height * 0.004));
  const ys = span(rows, Math.ceil(width * 0.004));
  if (!xs || !ys) return null;
  const pad = Math.round(Math.max(xs[1] - xs[0], ys[1] - ys[0]) * 0.04);
  const left = Math.max(0, xs[0] - pad);
  const top = Math.max(0, ys[0] - pad);
  const right = Math.min(width - 1, xs[1] + pad);
  const bottom = Math.min(height - 1, ys[1] + pad);
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

async function encodeWebp(input, output, width, alpha) {
  const flags = ['-quiet', '-q', alpha ? '84' : '80', '-m', '6'];
  let targetWidth = width;
  if (alpha) {
    flags.push('-alpha_q', '100');
    const bounds = visibleBounds(decodePng(await readFile(input)));
    if (bounds) {
      flags.push('-crop', String(bounds.left), String(bounds.top), String(bounds.width), String(bounds.height));
      targetWidth = Math.min(width, bounds.width);
    }
  }
  flags.push('-resize', String(targetWidth), '0');
  await run('cwebp', [...flags, input, '-o', output]);
  console.log(`  -> ${output}`);
}

async function main() {
  if (flag('--list-models')) return listImageModels();
  const [manifestPath, outArg] = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--only'));
  if (!manifestPath) {
    console.error('Usage: node generate-layers.mjs <manifest.json> [outDir] [--only id,id] [--force] | --list-models');
    process.exit(1);
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const base = dirname(resolve(manifestPath));
  const outDir = resolve(outArg ?? join(base, manifest.outDir));
  const cacheDir = resolve(join(base, manifest.cacheDir ?? '.layer-cache'));
  await mkdir(outDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  const only = option('--only')?.split(',');
  console.log(`Model ${MODEL} -> ${outDir}`);
  for (const layer of manifest.layers) {
    if (only && !only.includes(layer.id)) continue;
    try {
      await renderLayer(layer, manifest, cacheDir, outDir);
    } catch (error) {
      console.error(`  ${layer.id} failed: ${error.message}`);
      process.exitCode = 1;
    }
  }
}

main();
