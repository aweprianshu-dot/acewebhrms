import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Local-disk replacement for the subset of the Firebase Admin Storage `Bucket`
 * API used by this server (file().save/download/delete/copy/getSignedUrl,
 * getFiles). Files live under STORAGE_DIR on the server's own disk and are
 * served through /api/files/* using HMAC-signed URLs.
 */

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.pdf': 'application/pdf', '.json': 'application/json', '.txt': 'text/plain',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
};

export function contentTypeForPath(objectPath: string): string {
  return MIME_BY_EXT[path.extname(objectPath).toLowerCase()] || 'application/octet-stream';
}

export function normalizeObjectPath(objectPath: string): string {
  const cleaned = String(objectPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = cleaned.split('/');
  if (!cleaned || parts.some((p) => !p || p === '.' || p === '..') || cleaned.includes('\0')) {
    throw new Error(`Invalid storage path: ${objectPath}`);
  }
  return cleaned;
}

export class LocalFile {
  readonly name: string;
  metadata: { size?: number; contentType?: string } = {};
  private readonly bucket: LocalBucket;

  // No TS parameter properties: the server runs via Node's type stripping.
  constructor(bucket: LocalBucket, name: string) {
    this.bucket = bucket;
    this.name = normalizeObjectPath(name);
  }

  get absolutePath(): string {
    return path.join(this.bucket.root, ...this.name.split('/'));
  }

  async save(data: Buffer | string, _options?: unknown): Promise<void> {
    const target = this.absolutePath;
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, data, { mode: 0o640 });
    await fsp.rename(tmp, target);
  }

  async download(): Promise<[Buffer]> {
    return [await fsp.readFile(this.absolutePath)];
  }

  async exists(): Promise<[boolean]> {
    try { await fsp.access(this.absolutePath); return [true]; } catch { return [false]; }
  }

  async delete(options?: { ignoreNotFound?: boolean }): Promise<void> {
    try {
      await fsp.unlink(this.absolutePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' && options?.ignoreNotFound) return;
      throw err;
    }
  }

  async copy(destination: LocalFile | string): Promise<void> {
    const dest = typeof destination === 'string' ? this.bucket.file(destination) : destination;
    await fsp.mkdir(path.dirname(dest.absolutePath), { recursive: true });
    // Stored objects are never modified in place, so a hard link is a safe
    // zero-space copy (full backups would otherwise duplicate every file).
    await fsp.unlink(dest.absolutePath).catch(() => {});
    try {
      await fsp.link(this.absolutePath, dest.absolutePath);
    } catch {
      await fsp.copyFile(this.absolutePath, dest.absolutePath);
    }
  }

  /** Returns a relative URL served by /api/files. `expires` omitted = permanent link. */
  async getSignedUrl(options?: { action?: string; expires?: number | Date }): Promise<[string]> {
    const expires = options?.expires ? new Date(options.expires).getTime() : 0;
    return [this.bucket.signedUrl(this.name, expires)];
  }
}

export class LocalBucket {
  readonly root: string;
  private readonly secret: Buffer;

  constructor(root: string, secret?: string) {
    this.root = path.resolve(root);
    fs.mkdirSync(this.root, { recursive: true, mode: 0o750 });
    if (secret && secret.length >= 32) {
      this.secret = Buffer.from(secret, 'utf8');
    } else {
      const secretPath = path.join(this.root, '.signing-secret');
      if (!fs.existsSync(secretPath)) {
        fs.writeFileSync(secretPath, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
      }
      this.secret = Buffer.from(fs.readFileSync(secretPath, 'utf8').trim(), 'utf8');
    }
  }

  file(name: string): LocalFile {
    return new LocalFile(this, name);
  }

  async getFiles(options?: { prefix?: string; maxResults?: number; autoPaginate?: boolean }): Promise<[LocalFile[]]> {
    const prefix = options?.prefix ? String(options.prefix).replace(/^\/+/, '') : '';
    const max = options?.maxResults && options.maxResults > 0 ? options.maxResults : Infinity;
    const results: LocalFile[] = [];
    const walk = async (dir: string, rel: string): Promise<void> => {
      if (results.length >= max) return;
      let entries: fs.Dirent[];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (results.length >= max) return;
        if (entry.name.startsWith('.') || entry.name.endsWith('.tmp')) continue;
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (!prefix || prefix.startsWith(`${childRel}/`) || childRel.startsWith(prefix) || `${childRel}/`.startsWith(prefix)) {
            await walk(path.join(dir, entry.name), childRel);
          }
        } else if (entry.isFile() && (!prefix || childRel.startsWith(prefix))) {
          const f = this.file(childRel);
          try {
            const st = await fsp.stat(path.join(dir, entry.name));
            f.metadata = { size: st.size, contentType: contentTypeForPath(childRel) };
          } catch { /* file vanished */ }
          results.push(f);
        }
      }
    };
    await walk(this.root, '');
    return [results];
  }

  private sign(objectPath: string, expires: number): string {
    return crypto.createHmac('sha256', this.secret).update(`${objectPath}\n${expires}`).digest('base64url');
  }

  signedUrl(objectPath: string, expires = 0): string {
    const name = normalizeObjectPath(objectPath);
    const encoded = name.split('/').map(encodeURIComponent).join('/');
    const qs = new URLSearchParams({ sig: this.sign(name, expires) });
    if (expires) qs.set('exp', String(expires));
    return `/api/files/${encoded}?${qs.toString()}`;
  }

  verify(objectPath: string, sig: string, expires: number): boolean {
    if (expires && Date.now() > expires) return false;
    const expected = Buffer.from(this.sign(objectPath, expires));
    const given = Buffer.from(String(sig || ''));
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  }
}
