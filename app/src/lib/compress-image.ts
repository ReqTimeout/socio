/**
 * Kompres gambar di CLIENT sebelum dikirim sebagai bukti transfer.
 *
 * Bug 30 Nov 2026 (socio.my): foto HP 3–8MB → POST `?/uploadProof` dibalas
 * 413 Content Too Large. 413 datang dari adapter-node (`BODY_SIZE_LIMIT`,
 * default 512K) sebelum form action jalan, jadi guard 2MB tidak sempat
 * berbicara. Perbaikan dua lapis:
 *   1. `BODY_SIZE_LIMIT=10M` di Dockerfile runtime.
 *   2. Kompres di client ke target kecil, sehingga lolos limit adapter dan
 *      reverse proxy; R2 juga menyimpan objek ringan.
 *
 * Metode: decode (createImageBitmap, hormati EXIF orientation) → canvas →
 * JPEG, turunkan dimensi/kualitas sampai ≤ target. JPEG karena bukti transfer
 * berupa screenshot/foto: jauh lebih kecil dari PNG pada kualitas yang cukup
 * untuk admin membaca nomor referensi.
 *
 * Failsafe: browser tanpa canvas/createImageBitmap atau decode gagal → file
 * asli dikirim; server tetap memvalidasi dan membalas pesan yang ramah.
 */

/** Target akhir — tetap < 512KB (limit default adapter) agar bukti tetap
 *  terkirim walau env limit dilonggarkan/dihapus nanti. */
const TARGET_BYTES = 380_000;

/** Dimensi terpanjang maksimum — cukup tajam untuk admin membaca nomor. */
const MAX_DIM = 1600;

export type CompressedImage = { file: File; compressed: boolean; bytes: number };

/**
 * Kompres satu file gambar. Bukan gambar atau file yang sudah kecil
 * dikembalikan apa adanya (tanpa kerja, tanpa perubahan).
 */
export async function compressImage(
  file: File,
  opts: { target?: number; maxDim?: number } = {},
): Promise<CompressedImage> {
  const target = opts.target ?? TARGET_BYTES;
  const maxDim = opts.maxDim ?? MAX_DIM;

  if (!file.type.startsWith("image/") || file.size <= target) {
    return { file, compressed: false, bytes: file.size };
  }
  if (typeof createImageBitmap !== "function") {
    return { file, compressed: false, bytes: file.size };
  }

  // from-image = hormati EXIF orientation (foto HP sering rotated).
  const bmp = await createImageBitmap(file, {
    imageOrientation: "from-image",
  } as ImageBitmapOptions);
  const longest = Math.max(bmp.width, bmp.height) || 1;
  const base = Math.min(maxDim, longest);

  let best: CompressedImage | null = null;
  try {
    // Dimensi besar → kecil; tiap dimensi, kualitas tinggi → rendah.
    // Berhenti begitu ≤ target: kualitas terbaik yang muat dimenangkan.
    for (const scale of [1, 0.7, 0.45]) {
      const w = Math.max(1, Math.round((bmp.width * base * scale) / longest));
      const h = Math.max(1, Math.round((bmp.height * base * scale) / longest));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      // Latar putih: JPEG tidak punya alpha — screenshot PNG transparan jadi
      // hitam tanpa ini.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);

      for (const quality of [0.85, 0.7, 0.55]) {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", quality),
        );
        if (!blob) continue;
        const out: CompressedImage = {
          file: new File([blob], proofFileName(file.name), { type: "image/jpeg" }),
          compressed: true,
          bytes: blob.size,
        };
        if (!best || out.bytes < best.bytes) best = out;
        if (blob.size <= target) return out;
      }
    }
  } finally {
    bmp.close();
  }

  // Tidak pernah cukup kecil: kirim yang TERKECIL dicapai; guard server (2MB)
  // membalas pesan ramah, bukan 413.
  if (best && best.bytes < file.size) return best;
  return { file, compressed: false, bytes: file.size };
}

/** Ubah ekor nama file menjadi .jpg karena output selalu JPEG. */
function proofFileName(name: string): string {
  const stem = name.replace(/\.[^./\\]+$/, "") || "proof";
  return `${stem}.jpg`;
}

/**
 * Ganti file `proof` di FormData dengan versi terkompresi. Dipanggil dari
 * `use:enhance` SEBELUM request dikirim (formData masih bisa diubah).
 */
export async function compressProofField(formData: FormData, field = "proof"): Promise<void> {
  const file = formData.get(field);
  if (!(file instanceof File) || !file.size) return;
  try {
    const { file: out } = await compressImage(file);
    formData.set(field, out, out.name);
  } catch {
    // Biarkan file asli — server membalas pesan ramah jika terlalu besar.
  }
}
