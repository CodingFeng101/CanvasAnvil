/**
 * A message the plugin canvases show, in the host's language: Chinese for a zh-* browser
 * language, English otherwise. The canvases run inside Codex or Claude Code, where the site's
 * language setting does not reach, so the webview's own language decides.
 */
export function say(zh: string, en: string): string {
  try {
    const first = (navigator.languages?.[0] || navigator.language || "").toLowerCase();
    return first.startsWith("zh") ? zh : en;
  } catch {
    return zh;
  }
}
