import * as fs from "fs";
import * as path from "path";

/**
 * Share the images a reply cites as Slack file uploads, so diagrams display in
 * the thread instead of as links readers may not be able to open.
 *
 * Only two sources, both off unless configured:
 * - GitHub links to a configured repo, served from the bot's local copy
 *   (SHARE_GITHUB_IMAGES="owner/repo=local/dir,..."), never from the network.
 * - Google Drive links, downloaded with the bot account's read-only token
 *   (SHARE_DRIVE_IMAGES_HEADERS=<file with {"Authorization": "Bearer ..."}>).
 *
 * Images only, at most MAX_IMAGES per reply and MAX_IMAGE_BYTES each. Local
 * files must resolve inside their configured directory, so a reply cannot make
 * the bot upload anything else from disk (.env, tokens).
 */

export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp"];

export interface GithubImageRef {
  kind: "github";
  repo: string; // owner/repo, lower case
  filePath: string; // path inside the repo
}

export interface DriveImageRef {
  kind: "drive";
  fileId: string;
}

export type ImageRef = GithubImageRef | DriveImageRef;

export interface ImageSharingConfig {
  githubRepos: Record<string, string>; // owner/repo (lower case) -> local dir
  driveHeadersFile?: string;
}

/** Parse SHARE_GITHUB_IMAGES / SHARE_DRIVE_IMAGES_HEADERS. */
export const parseImageSharingConfig = (
  env: Record<string, string | undefined>,
): ImageSharingConfig => {
  const githubRepos: Record<string, string> = {};
  for (const entry of (env.SHARE_GITHUB_IMAGES || "").split(",")) {
    const [repo, dir] = entry.split("=").map(s => s?.trim());
    if (repo && dir && /^[\w.-]+\/[\w.-]+$/.test(repo)) {
      githubRepos[repo.toLowerCase()] = dir;
    }
  }
  const driveHeadersFile = env.SHARE_DRIVE_IMAGES_HEADERS?.trim() || undefined;
  return { githubRepos, driveHeadersFile };
};

export const isImageSharingEnabled = (cfg: ImageSharingConfig): boolean =>
  Object.keys(cfg.githubRepos).length > 0 || !!cfg.driveHeadersFile;

const hasImageExtension = (p: string): boolean =>
  IMAGE_EXTENSIONS.includes(path.extname(p).toLowerCase());

/** Find the image links in a reply that a configured source can serve. */
export const extractImageRefs = (
  text: string,
  cfg: ImageSharingConfig,
): ImageRef[] => {
  const refs: ImageRef[] = [];
  const seen = new Set<string>();
  const add = (key: string, ref: ImageRef) => {
    if (!seen.has(key) && refs.length < MAX_IMAGES) {
      seen.add(key);
      refs.push(ref);
    }
  };

  // https://github.com/<owner>/<repo>/(blob|raw)/<branch>/<path>
  // https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>
  const github =
    /https?:\/\/(?:github\.com\/([\w.-]+)\/([\w.-]+)\/(?:blob|raw)|raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+))\/[\w.-]+\/([^\s|>)\]"'?#]+)/gi;
  for (const m of text.matchAll(github)) {
    const repo = `${m[1] || m[3]}/${m[2] || m[4]}`.toLowerCase();
    const filePath = decodeURIComponent(m[5]);
    if (cfg.githubRepos[repo] && hasImageExtension(filePath)) {
      add(`gh:${repo}:${filePath}`, { kind: "github", repo, filePath });
    }
  }

  if (cfg.driveHeadersFile) {
    // drive.google.com/file/d/<id>, drive.google.com/open?id=<id>, .../uc?id=<id>
    const drive =
      /https?:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^\s>|]*&)?id=)([\w-]{20,})/gi;
    for (const m of text.matchAll(drive)) {
      add(`drive:${m[1]}`, { kind: "drive", fileId: m[1] });
    }
  }
  return refs;
};

/**
 * Resolve a GitHub ref to a local file inside its configured directory, or
 * null when it escapes the directory, is not an image, is missing or too big.
 */
export const resolveLocalImage = (
  ref: GithubImageRef,
  cfg: ImageSharingConfig,
  baseDir: string = process.cwd(),
): string | null => {
  const localDir = cfg.githubRepos[ref.repo];
  if (!localDir || !hasImageExtension(ref.filePath)) return null;
  const root = path.resolve(baseDir, localDir);
  const target = path.resolve(root, ref.filePath);
  if (!target.startsWith(root + path.sep)) return null;
  try {
    const real = fs.realpathSync(target);
    const realRoot = fs.realpathSync(root);
    if (!real.startsWith(realRoot + path.sep)) return null;
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return null;
    return real;
  } catch {
    return null;
  }
};

/** Download a Drive image with the bot account's token; null if not an image. */
export const fetchDriveImage = async (
  fileId: string,
  cfg: ImageSharingConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ data: Buffer; filename: string } | null> => {
  if (!cfg.driveHeadersFile) return null;
  const headers = JSON.parse(fs.readFileSync(cfg.driveHeadersFile, "utf-8"));
  const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`;
  const metaRes = await fetchImpl(
    `${base}?fields=name,mimeType,size&supportsAllDrives=true`,
    { headers },
  );
  if (!metaRes.ok) return null;
  const meta: any = await metaRes.json();
  if (!String(meta.mimeType || "").startsWith("image/")) return null;
  if (Number(meta.size || 0) > MAX_IMAGE_BYTES) return null;
  const fileRes = await fetchImpl(`${base}?alt=media&supportsAllDrives=true`, {
    headers,
  });
  if (!fileRes.ok) return null;
  const data = Buffer.from(await fileRes.arrayBuffer());
  if (data.length > MAX_IMAGE_BYTES) return null;
  return { data, filename: meta.name || `${fileId}.png` };
};
