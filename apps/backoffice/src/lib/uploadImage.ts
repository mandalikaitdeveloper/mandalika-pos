/** Server-signed Cloudinary upload (plan §8). Secret never touches the client. */

import type { UploadSignature } from '@mandalika/api'
import { api } from '../api'

// The folders the server signs for.
export type UploadFolder =
  | 'mandalika-pos/products' | 'mandalika-pos/settings'
  | 'mandalika-pos/outlets' | 'mandalika-pos/warehouses'

export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp'
export const IMAGE_FILE_MESSAGE = 'Pilih gambar JPG, PNG, atau WebP berukuran maksimal 5 MB.'
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

export function isUploadableImage(file: Pick<File, 'type' | 'size'>): boolean {
  return IMAGE_ACCEPT.split(',').includes(file.type) && file.size <= MAX_IMAGE_BYTES
}

export async function uploadImage(
  file: File,
  folder: UploadFolder = 'mandalika-pos/products',
): Promise<string> {
  if (!isUploadableImage(file)) throw new Error(IMAGE_FILE_MESSAGE)
  const sig: UploadSignature = await api.signUpload({ folder, forwardsFields: true })
  const form = new FormData()
  form.append('file', file)
  form.append('api_key', sig.apiKey)
  form.append('signature', sig.signature)
  // Every signed field goes with the file. A server without `fields` signed only these two.
  const signed = sig.fields ?? { timestamp: String(sig.timestamp), ...(sig.folder ? { folder: sig.folder } : {}) }
  for (const [name, value] of Object.entries(signed)) form.append(name, value)

  const res = await fetch(
    `https://api.cloudinary.com/v1_1/${sig.cloudName}/image/upload`,
    { method: 'POST', body: form },
  )
  if (!res.ok) throw new Error('Cloudinary upload failed')
  const json = (await res.json()) as { secure_url: string }
  return json.secure_url
}

export function getThumbnailUrl(url: string, width = 400, height = 400): string {
  if (!url || !url.includes('cloudinary.com')) return url
  return url.replace(
    '/upload/',
    `/upload/w_${width},h_${height},c_fill,q_auto,f_auto/`,
  )
}
