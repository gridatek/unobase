import { ApiError, type FeatureContext } from '@unobase/core';
import { MEDIA_RANGE } from '@unobase/core/internal';

/** A private file, for its bucket's rule. */
export interface BucketFile {
  id: string;
  name: string;
  size: number;
  contentType: string;
  bucket: string;
  /** Who uploaded it. */
  ownerId: string;
  /** When it was sent, in ISO 8601. */
  createdAt: string;
}

export interface Bucket {
  public?: boolean;
  /**
   * Who may download a private file, besides who uploaded it: a login is needed. Queries on `ub.db` run as the user who
   * asks. Only `true` lets in.
   */
  authorize?: (file: BucketFile, ub: FeatureContext) => Promise<boolean> | boolean;
  /** Required to upload. */
  role?: string;
  maxFileSizeMb?: number;
  allowedTypes?: readonly string[];
  /** Discard after an hour unless claimed in SQL. */
  temporary?: boolean;
  /** Decode a JPEG, PNG or WebP, strip metadata and save WebP. */
  image?: { width: number; height?: number; thumbnail?: number };
}

export interface StoragePolicy {
  buckets?: Record<string, Bucket>;
  /** Keep accepting ordinary uploads alongside named buckets. */
  allowUnbucketed?: boolean;
}

export function checkBuckets({ buckets }: StoragePolicy): void {
  for (const [name, bucket] of Object.entries(buckets ?? {})) {
    const { image, maxFileSizeMb: size, allowedTypes } = bucket;
    const invalid = (reason: string) => new Error(`Storage bucket "${name}": ${reason}`);
    if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw invalid('invalid name');
    if (bucket.authorize !== undefined && typeof bucket.authorize !== 'function') throw invalid('authorize must be a function');
    if (bucket.public && bucket.authorize) throw invalid('its files are public: anyone reads them, authorize would not be asked');
    if (bucket.role !== undefined && !bucket.role.trim()) throw invalid('empty role');
    if (size !== undefined && (!Number.isInteger(size) || size < 1 || size > 1024)) throw invalid('invalid size in MB');
    if (allowedTypes && (!allowedTypes.length || allowedTypes.some(type => !MEDIA_RANGE.test(type)))) {
      throw invalid('expected content types like image/jpeg or image/*');
    }
    if (!image) continue;
    if (image.thumbnail && !bucket.public) throw invalid('thumbnails require public images');
    for (const n of [image.width, image.height ?? 1, image.thumbnail ?? 1]) {
      if (!Number.isInteger(n) || n < 1 || n > 4096) throw invalid('image dimensions must be 1 to 4096');
    }
  }
}

export function uploadBucket(policy: StoragePolicy, form: FormData): { name: string | null; bucket: Bucket } {
  const name = form.get('bucket');
  if (name === null && (!policy.buckets || policy.allowUnbucketed)) return { name, bucket: {} };
  if (typeof name !== 'string' || !policy.buckets || !Object.hasOwn(policy.buckets, name)) {
    throw ApiError.badRequest('invalid_input', 'Choose a configured storage bucket');
  }
  if (form.has('public')) throw ApiError.badRequest('invalid_input', 'The bucket determines visibility');
  return { name, bucket: policy.buckets[name] };
}

/** Optional for ordinary storage, including when a one-app build bundles the backend. */
export function loadSharp() {
  return import('sharp').catch((cause: unknown) => {
    throw new Error('Image buckets need sharp. Run npm install sharp in the backend and keep sharp external when bundling.', { cause });
  });
}

export async function picture(file: File, image: NonNullable<Bucket['image']>) {
  const { default: sharp } = await loadSharp();
  const input = Buffer.from(await file.arrayBuffer());
  const invalid = () => new ApiError(415, 'unsupported_type', 'Expected a valid JPEG, PNG or WebP image');
  // Only pass the three raster formats to the decoder. Bound decoded pixels independently of compressed bytes.
  const signature = input.toString('hex', 0, 12);
  const type = signature.startsWith('ffd8ff') ? 'image/jpeg'
    : signature.startsWith('89504e470d0a1a0a') ? 'image/png'
    : /^52494646.{8}57454250$/.test(signature) ? 'image/webp' : null;
  if (!type || type !== file.type.split(';')[0]) throw invalid();
  try {
    const source = sharp(input, { limitInputPixels: 40_000_000 }).autoOrient();
    const main = await source.resize({
      width: image.width, height: image.height ?? image.width,
      fit: image.height ? 'cover' : 'inside', withoutEnlargement: !image.height,
    }).webp().toBuffer();
    const thumbnail = image.thumbnail
      ? await sharp(main).resize(image.thumbnail, image.thumbnail, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer()
      : undefined;
    return { main, thumbnail };
  } catch {
    throw invalid();
  }
}
