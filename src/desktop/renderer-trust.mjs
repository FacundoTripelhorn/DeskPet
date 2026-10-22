import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Which renderer pages main trusts, and where each one is allowed to live (Issue #36).
 *
 * DeskPet has exactly two trusted pages, Dinosaurio (`pet`) and the conversation panel (`panel`).
 * A page is trusted only at its own entrypoint:
 *
 * - Production: the built file `<rendererDirectory>/pet.html` or `panel.html`, the same files main
 *   loads. A URL is turned back into a filesystem path (`fileURLToPath`, which decodes percent
 *   escapes, maps drive letters and UNC hosts, and refuses encoded `/` or `\`) and compared with
 *   the expected absolute path. Another folder holding a `panel.html` is a different path and is
 *   not trusted. On Windows the comparison is case-insensitive, as the filesystem is, and the
 *   path is normalized first; Chromium may also report the drive letter in a different case.
 * - Development (`DESKPET_DEV=1`): exactly `<devOrigin>/pet.html` or `/panel.html` on the Vite
 *   server's own origin (scheme, host and port). Other routes on that server, such as Vite's
 *   `/@fs/` file access or `/src/...`, are not pages and are not trusted.
 *
 * URL policy, in both modes:
 * - A query string (`?`, even an empty one) is refused: main never loads a page with one, so a
 *   query means a navigation main did not make.
 * - A fragment (`#...`) is ignored. It is a same-document location that cannot change which file
 *   or origin the page came from, so an in-page anchor must not cut a page off from IPC.
 * - User info, other schemes, hosts, ports and malformed or undecodable URLs are refused.
 *
 * A trusted URL is never enough on its own: `assertSender` also requires the IPC to come from a
 * window allowed on that route, and that window must be showing its own page, so the pet window
 * showing `panel.html` gets none of the panel's routes and none of its own.
 *
 * @typedef {"pet" | "panel"} RendererPage
 */

/** @type {readonly RendererPage[]} */
export const RENDERER_PAGES = Object.freeze(["pet", "panel"]);

/**
 * @param {{
 *   dev?: boolean;
 *   devOrigin?: string;
 *   rendererDirectory?: string;
 *   windows?: boolean;
 * }} options `windows` selects Windows path and file URL rules; main passes the real platform.
 */
export function createRendererTrust({ dev = false, devOrigin, rendererDirectory, windows = process.platform === "win32" }) {
  const pathApi = windows ? path.win32 : path.posix;
  let origin = "";
  if (dev) {
    origin = new URL(String(devOrigin)).origin;
    if (origin === "null") throw new Error("The development renderer needs an http(s) origin.");
  } else if (typeof rendererDirectory !== "string" || !pathApi.isAbsolute(rendererDirectory)) {
    throw new Error("The renderer directory must be an absolute path.");
  }

  /** @param {string} file */
  const pathKey = (file) => {
    const normalized = pathApi.normalize(file);
    return windows ? normalized.toLowerCase() : normalized;
  };
  /** @param {RendererPage} page */
  const entryPath = (page) => pathApi.resolve(/** @type {string} */ (rendererDirectory), `${page}.html`);
  /** @type {Map<string, RendererPage>} */
  const entryKeys = new Map(dev ? [] : RENDERER_PAGES.map((page) => [pathKey(entryPath(page)), page]));

  /**
   * The one URL main loads for a page. It is built the same way it is checked, so a folder name
   * with `%`, `#` or spaces still round-trips.
   * @param {RendererPage} page
   * @returns {string}
   */
  function entryUrl(page) {
    if (!RENDERER_PAGES.includes(page)) throw new Error("Unknown renderer page.");
    if (dev) return `${origin}/${page}.html`;
    return pathToFileURL(entryPath(page), { windows }).href;
  }

  /**
   * The trusted page a URL is, or null.
   * @param {unknown} url
   * @returns {RendererPage | null}
   */
  function pageForUrl(url) {
    if (typeof url !== "string" || url === "") return null;
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    // `URL.search` is "" for a bare "?", so look at the URL itself, without its fragment.
    if (parsed.href.split("#", 1)[0].includes("?")) return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    if (dev) {
      if (parsed.origin !== origin) return null;
      return RENDERER_PAGES.find((page) => parsed.pathname === `/${page}.html`) ?? null;
    }
    if (parsed.protocol !== "file:") return null;
    let file;
    try {
      file = fileURLToPath(parsed, { windows });
    } catch {
      return null;
    }
    return entryKeys.get(pathKey(file)) ?? null;
  }

  /**
   * Throws unless the IPC came from one of `allowed`, and that window is on its own entrypoint.
   * @param {{ sender: unknown; frameUrl: unknown }} event
   * @param {Array<{ contents: unknown; page: RendererPage } | null | undefined>} allowed
   */
  function assertSender({ sender, frameUrl }, allowed) {
    const page = pageForUrl(frameUrl);
    if (!page) throw new Error("Untrusted sender.");
    if (!allowed.some((entry) => entry != null && entry.contents === sender && entry.page === page)) {
      throw new Error("Untrusted window.");
    }
  }

  /**
   * A window may only navigate to its own page; `will-navigate` cancels everything else.
   * @param {RendererPage} page
   * @param {unknown} url
   */
  function allowsNavigation(page, url) {
    return pageForUrl(url) === page;
  }

  return { entryUrl, pageForUrl, assertSender, allowsNavigation };
}
