import sharp from 'sharp'
import { z } from 'zod'

export const image = z.strictObject({
  type: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  content: z.string().min(12).max(699052).base64(),
})

// Só o resultado da decodificação e recodificação pode sair do servidor.
// Não repassar caminhos, metadados, perfis, animações ou a imagem de origem.
export async function raster(input: z.infer<typeof image>, cover = false) {
  const bytes = Buffer.from(input.content, 'base64')
  if (bytes.length > 524288 || bytes.toString('base64') !== input.content) return
  const sig = bytes.subarray(0, 12).toString('hex')
  const format =
    sig.startsWith('89504e470d0a1a0a') &&
    bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082'
      ? 'png'
      : sig.startsWith('ffd8ff') && bytes.subarray(-2).toString('hex') === 'ffd9'
        ? 'jpeg'
        : sig.startsWith('52494646') &&
            sig.endsWith('57454250') &&
            bytes.readUInt32LE(4) + 8 === bytes.length
          ? 'webp'
          : null
  if (!format || input.type !== 'image/' + format) return
  if (format === 'png') {
    for (let at = 8; at < bytes.length;) {
      if (at + 12 > bytes.length) return
      const type = bytes.toString('latin1', at + 4, at + 8)
      at += bytes.readUInt32BE(at) + 12
      if (at > bytes.length || type === 'acTL' || (type === 'IEND' && at !== bytes.length)) return
    }
  }
  try {
    const file = sharp(bytes, { failOn: 'warning', limitInputPixels: 2048 * 2048 })
    const meta = await file.metadata()
    if (
      meta.format !== format ||
      (meta.pages ?? 1) !== 1 ||
      !meta.width ||
      !meta.height ||
      meta.width > 2048 ||
      meta.height > 2048
    )
      return
    const logo = await file
      .rotate()
      .resize(cover ? 1360 : 256, cover ? 510 : 256, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer()
    if (logo.length <= (cover ? 524288 : 262144)) return logo
  } catch {
    return
  }
}
