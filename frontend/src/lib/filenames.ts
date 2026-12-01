// A name the user typed, made safe to save: no folder or reserved characters, never empty,
// and always ending in `extension` (with its dot) so the file opens in the right program.
// Kept apart from lib/exports.ts so code that builds files does not load the API client.
export function safeFilename(typed: string, extension: string, fallback: string): string {
  const name = typed.replace(/[\/:*?"<>|]/g, "-").trim();
  const base = name.toLowerCase().endsWith(extension) ? name.slice(0, -extension.length) : name;
  return base.trim() ? `${base.trim()}${extension}` : fallback;
}
