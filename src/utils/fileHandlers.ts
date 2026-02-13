export type FileHandler = {
  id: string;
  extensions: string[];
  kind: "media" | "unsupported";
  mediaType?: "image" | "video" | "audio";
};

export const fileHandlers: FileHandler[] = [
  { id: "image", extensions: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"], kind: "media", mediaType: "image" },
  { id: "video", extensions: [".mp4", ".webm", ".ogv", ".ogg"], kind: "media", mediaType: "video" },
  { id: "audio", extensions: [".mp3", ".wav", ".ogg"], kind: "media", mediaType: "audio" },
];

export function getHandlerByName(name: string): FileHandler | null {
  const lower = name.toLowerCase();
  return fileHandlers.find((h) => h.extensions.some((ext) => lower.endsWith(ext))) ?? null;
}
