/**
 * Clipboard best-effort in the sandboxed Electron renderer.
 * Do not claim a copy succeeded if both permitted paths fail.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    document.body.appendChild(area);
    try {
      area.select();
      return document.execCommand("copy") === true;
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
}
