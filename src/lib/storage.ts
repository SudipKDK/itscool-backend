/**
 * Private object storage for documents (any S3-compatible service: AWS S3 in production,
 * SeaweedFS in dev). Objects are never public: downloads go through short-lived signed URLs
 * issued only after the API has checked access.
 */
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../config/env.js";

const base: S3ClientConfig = {
  region: env.S3_REGION,
  forcePathStyle: !!env.S3_ENDPOINT, // S3-compatible servers serve buckets as paths, not subdomains
  // Only send checksums when an operation requires them: several S3-compatible servers reject
  // the flexible-checksum headers newer SDKs add by default.
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
  ...(env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY && {
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
  }),
};

const client = new S3Client({ ...base, ...(env.S3_ENDPOINT && { endpoint: env.S3_ENDPOINT }) });
// Signing is offline; this client only decides which origin appears in links handed to browsers.
const signer = env.S3_PUBLIC_ENDPOINT ? new S3Client({ ...base, endpoint: env.S3_PUBLIC_ENDPOINT }) : client;
const Bucket = env.S3_BUCKET;

export async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
  await client.send(new PutObjectCommand({ Bucket, Key: key, Body: body, ContentType: contentType, ContentLength: body.length }));
}

export async function deleteObject(key: string): Promise<void> {
  await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
}

/** RFC 6266 attachment header: ASCII fallback plus the exact UTF-8 name. */
export function attachmentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * Short-lived link that always downloads (never renders inline in our origin's context) with the
 * content type we verified at upload, whatever the stored object claims.
 */
export function signedDownloadUrl(key: string, filename: string, contentType: string, expiresIn = 60): Promise<string> {
  return getSignedUrl(
    signer,
    new GetObjectCommand({ Bucket, Key: key, ResponseContentDisposition: attachmentDisposition(filename), ResponseContentType: contentType }),
    { expiresIn }
  );
}

/** Readiness probe: the bucket answers with our credentials. */
export async function checkStorage(): Promise<void> {
  await client.send(new HeadBucketCommand({ Bucket }));
}

/** Dev/test convenience: create the bucket if missing. Production buckets are provisioned separately. */
export async function ensureBucket(): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket }));
  } catch (e) {
    const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status !== 404) throw e;
    await client.send(new CreateBucketCommand({ Bucket }));
  }
}
