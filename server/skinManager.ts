import fs from 'node:fs';
import path from 'node:path';

const SKINS_DIR = path.resolve(process.cwd(), 'data', 'skins');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_SKIN_BYTES = 512 * 1024; // 512 KB

function ensureSkinsDir(): void {
  if (!fs.existsSync(SKINS_DIR)) {
    fs.mkdirSync(SKINS_DIR, { recursive: true });
  }
}

export function validateMinecraftSkinPng(buffer: Buffer): { width: number; height: number } {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) {
    throw new Error('Skin file is too small or empty.');
  }
  if (buffer.length > MAX_SKIN_BYTES) {
    throw new Error('Skin PNG must be 512 KB or smaller.');
  }
  if (!buffer.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error('Invalid file format. Please upload a valid .png Minecraft skin file.');
  }
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error('Corrupt PNG header.');
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const isValidDims =
    (width === 64 && height === 64) ||
    (width === 64 && height === 32) ||
    (width === 128 && height === 128);

  if (!isValidDims) {
    throw new Error(
      `Invalid Minecraft skin dimensions (${width}x${height}). Please use a standard 64x64, 64x32, or 128x128 PNG skin.`
    );
  }

  return { width, height };
}

export async function uploadPngToMineSkin(
  buffer: Buffer,
  skinModel: 'classic' | 'slim',
  name: string
): Promise<{ textureUrl: string | null; mineSkinPage: string | null; warning: string | null }> {
  try {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(buffer)], { type: 'image/png' });
    form.append('file', blob, `${name.replace(/[^a-zA-Z0-9_-]/g, '') || 'skin'}.png`);
    form.append('variant', skinModel === 'slim' ? 'slim' : 'classic');
    form.append('visibility', '1'); // Unlisted

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 14_000);
    const res = await fetch('https://api.mineskin.org/generate/upload', {
      method: 'POST',
      headers: {
        'User-Agent': 'SquadLounge/1.0',
      },
      body: form,
      signal: controller.signal,
    }).finally(() => clearTimeout(timeout));

    if (!res.ok) {
      return {
        textureUrl: null,
        mineSkinPage: null,
        warning: `MineSkin returned HTTP ${res.status}; saved PNG locally and using hosted PNG URL.`,
      };
    }

    const json = (await res.json()) as {
      idStr?: string;
      data?: { texture?: { url?: string } };
    };
    const textureUrl = json.data?.texture?.url || null;
    const mineSkinPage = json.idStr ? `https://mineskin.org/${json.idStr}` : null;

    return { textureUrl, mineSkinPage, warning: null };
  } catch (err) {
    return {
      textureUrl: null,
      mineSkinPage: null,
      warning: `Could not reach MineSkin (${err instanceof Error ? err.message : 'network error'}); saved PNG locally and using hosted PNG URL.`,
    };
  }
}

export async function saveCharacterSkinPng(params: {
  characterId: string;
  base64Png: string;
  skinModel: 'classic' | 'slim';
  appBaseUrl?: string;
}): Promise<{
  filename: string;
  width: number;
  height: number;
  skinUrl: string;
  signedViaMineSkin: boolean;
  warning: string | null;
}> {
  const rawBase64 = params.base64Png.replace(/^data:image\/png;base64,/i, '').trim();
  const buffer = Buffer.from(rawBase64, 'base64');
  const { width, height } = validateMinecraftSkinPng(buffer);

  ensureSkinsDir();
  const safeCharId = params.characterId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'char';
  const filename = `${safeCharId}-${Date.now()}.png`;
  const resolved = path.resolve(SKINS_DIR, filename);

  if (!resolved.startsWith(SKINS_DIR + path.sep)) {
    throw new Error('Invalid skin file destination.');
  }

  // Clean up previous local PNG files for this character
  try {
    for (const existing of fs.readdirSync(SKINS_DIR)) {
      if (existing.startsWith(`${safeCharId}-`) && existing.endsWith('.png')) {
        fs.unlinkSync(path.join(SKINS_DIR, existing));
      }
    }
  } catch {
    // ignore cleanup issues
  }

  fs.writeFileSync(resolved, buffer);

  const mineSkin = await uploadPngToMineSkin(buffer, params.skinModel, safeCharId);
  const localHostedUrl = params.appBaseUrl
    ? `${params.appBaseUrl.replace(/\/$/, '')}/api/skins/${encodeURIComponent(filename)}`
    : `/api/skins/${encodeURIComponent(filename)}`;

  const bestUrl = mineSkin.textureUrl || localHostedUrl;

  return {
    filename,
    width,
    height,
    skinUrl: bestUrl,
    signedViaMineSkin: Boolean(mineSkin.textureUrl),
    warning: mineSkin.warning,
  };
}

export function resolveSafeSkinPath(requestedFilename: string): string | null {
  ensureSkinsDir();
  const base = path.basename(requestedFilename);
  if (!/^[a-zA-Z0-9_-]+\.png$/.test(base)) {
    return null;
  }
  const resolved = path.resolve(SKINS_DIR, base);
  if (!resolved.startsWith(SKINS_DIR + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
}
