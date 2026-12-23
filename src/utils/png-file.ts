import { writeFile } from "@tauri-apps/plugin-fs";

// Binary counterpart of writeTextFile for locally generated images (share card PNG).
export async function writePngFile(path: string, bytes: Uint8Array): Promise<void> {
  await writeFile(path, bytes);
}
