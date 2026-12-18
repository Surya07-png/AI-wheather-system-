import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { env } from '../../config/env.js';

export interface StorageProvider {
  save(buffer: Buffer, ext: string, contentType: string): Promise<string>;
  delete(photoUrl: string): Promise<void>;
}

export class LocalDiskStorage implements StorageProvider {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
  }

  async save(buffer: Buffer, ext: string): Promise<string> {
    await fs.mkdir(this.dir, { recursive: true });
    const filename = `${crypto.randomUUID()}.${ext}`;
    const fullPath = path.join(this.dir, filename);
    await fs.writeFile(fullPath, buffer);
    return `/uploads/${filename}`;
  }

  async delete(photoUrl: string): Promise<void> {
    const filename = path.basename(photoUrl);
    if (!filename) return;
    await fs.rm(path.join(this.dir, filename), { force: true });
  }
}

export class S3Storage implements StorageProvider {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicUrl: string;

  constructor() {
    if (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
      throw new Error('S3 storage configured without S3_BUCKET / credentials');
    }
    this.bucket = env.S3_BUCKET;
    this.publicUrl = (env.S3_PUBLIC_URL || `https://${env.S3_BUCKET}.s3.${env.S3_REGION}.amazonaws.com`).replace(
      /\/$/,
      '',
    );
    this.client = new S3Client({
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT || undefined,
      forcePathStyle: Boolean(env.S3_ENDPOINT),
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
    });
  }

  async save(buffer: Buffer, ext: string, contentType: string): Promise<string> {
    const key = `reports/${crypto.randomUUID()}.${ext}`;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: buffer,
        ContentType: contentType,
      }),
    );
    return `${this.publicUrl}/${key}`;
  }

  async delete(photoUrl: string): Promise<void> {
    const prefix = `${this.publicUrl}/`;
    const key = photoUrl.startsWith(prefix) ? photoUrl.slice(prefix.length) : photoUrl.replace(/^\//, '');
    if (!key) return;
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

let instance: StorageProvider | null = null;

export function getStorageProvider(): StorageProvider {
  if (!instance) {
    instance = env.STORAGE_DRIVER === 's3' ? new S3Storage() : new LocalDiskStorage(env.UPLOAD_DIR);
  }
  return instance;
}
