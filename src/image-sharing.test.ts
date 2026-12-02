import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  MAX_IMAGES,
  extractImageRefs,
  fetchDriveImage,
  isImageSharingEnabled,
  listWorkspaceImages,
  parseImageSharingConfig,
  resolveLocalImage,
} from "./image-sharing";

const cfg = parseImageSharingConfig({
  SHARE_GITHUB_IMAGES: "NEXQ-LTD/ask-nex=data/ask-nex",
  SHARE_DRIVE_IMAGES_HEADERS: "/tmp/drive-headers.json",
});

describe("parseImageSharingConfig", () => {
  it("is off when nothing is configured", () => {
    expect(isImageSharingEnabled(parseImageSharingConfig({}))).toBe(false);
  });

  it("parses repos (case-insensitive) and the Drive headers file", () => {
    expect(cfg.githubRepos).toEqual({ "nexq-ltd/ask-nex": "data/ask-nex" });
    expect(cfg.driveHeadersFile).toBe("/tmp/drive-headers.json");
  });

  it("ignores malformed repo entries", () => {
    const c = parseImageSharingConfig({ SHARE_GITHUB_IMAGES: "nope,a/b=,=x" });
    expect(c.githubRepos).toEqual({});
  });
});

describe("extractImageRefs", () => {
  it("finds images of configured repos in Slack and raw links", () => {
    const text =
      "<https://github.com/NEXQ-LTD/ask-nex/blob/main/documents/a%20b.png|diagram> " +
      "https://raw.githubusercontent.com/NEXQ-LTD/ask-nex/main/documents/c.jpg";
    expect(extractImageRefs(text, cfg)).toEqual([
      { kind: "github", repo: "nexq-ltd/ask-nex", filePath: "documents/a b.png" },
      { kind: "github", repo: "nexq-ltd/ask-nex", filePath: "documents/c.jpg" },
    ]);
  });

  it("ignores other repos and non-image files", () => {
    const text =
      "https://github.com/NEXQ-LTD/other/blob/main/x.png " +
      "https://github.com/NEXQ-LTD/ask-nex/blob/main/README.md";
    expect(extractImageRefs(text, cfg)).toEqual([]);
  });

  it("finds Drive file ids only when Drive is configured", () => {
    const text =
      "<https://drive.google.com/file/d/1iyLTbk-2hI-ErB31ZreH2tS4Mjrhj1wJ/view|png>";
    expect(extractImageRefs(text, cfg)).toEqual([
      { kind: "drive", fileId: "1iyLTbk-2hI-ErB31ZreH2tS4Mjrhj1wJ" },
    ]);
    const noDrive = parseImageSharingConfig({ SHARE_GITHUB_IMAGES: "a/b=c" });
    expect(extractImageRefs(text, noDrive)).toEqual([]);
  });

  it("dedupes and caps the number of images", () => {
    const links = Array.from(
      { length: MAX_IMAGES + 2 },
      (_, i) => `https://github.com/NEXQ-LTD/ask-nex/blob/main/d${i}.png`,
    );
    const refs = extractImageRefs([...links, links[0]].join(" "), cfg);
    expect(refs).toHaveLength(MAX_IMAGES);
  });
});

describe("resolveLocalImage", () => {
  let base: string;
  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "img-share-"));
    fs.mkdirSync(path.join(base, "data/ask-nex/documents"), { recursive: true });
    fs.writeFileSync(path.join(base, "data/ask-nex/documents/a.png"), "png");
    fs.writeFileSync(path.join(base, ".env.png"), "secret");
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

  const ref = (filePath: string) =>
    ({ kind: "github", repo: "nexq-ltd/ask-nex", filePath }) as const;

  it("resolves an existing image inside the configured directory", () => {
    expect(resolveLocalImage(ref("documents/a.png"), cfg, base)).toBe(
      fs.realpathSync(path.join(base, "data/ask-nex/documents/a.png")),
    );
  });

  it("refuses paths escaping the directory", () => {
    expect(resolveLocalImage(ref("../../.env.png"), cfg, base)).toBeNull();
  });

  it("refuses missing files and non-images", () => {
    expect(resolveLocalImage(ref("documents/missing.png"), cfg, base)).toBeNull();
    expect(resolveLocalImage(ref("documents/a.txt"), cfg, base)).toBeNull();
  });
});

describe("fetchDriveImage", () => {
  let headersFile: string;
  beforeAll(() => {
    headersFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "drv-")), "h.json");
    fs.writeFileSync(headersFile, JSON.stringify({ Authorization: "Bearer t" }));
  });

  const response = (body: any, ok = true) =>
    ({
      ok,
      json: async () => body,
      arrayBuffer: async () => new TextEncoder().encode("img").buffer,
    }) as any;

  it("downloads an image with the configured headers", async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(response({ name: "d.png", mimeType: "image/png", size: "3" }))
      .mockResolvedValueOnce(response({}));
    const out = await fetchDriveImage(
      "FILEID",
      { githubRepos: {}, driveHeadersFile: headersFile },
      fetchImpl,
    );
    expect(out?.filename).toBe("d.png");
    expect(out?.data.toString()).toBe("img");
    expect(fetchImpl.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer t" });
  });

  it("skips files that are not images", async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(response({ name: "x.pdf", mimeType: "application/pdf", size: "3" }));
    const out = await fetchDriveImage(
      "FILEID",
      { githubRepos: {}, driveHeadersFile: headersFile },
      fetchImpl,
    );
    expect(out).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("listWorkspaceImages", () => {
  let ws: string;
  beforeEach(() => {
    ws = fs.mkdtempSync(path.join(os.tmpdir(), "ws-"));
    fs.mkdirSync(path.join(ws, "outputs"));
  });
  afterEach(() => fs.rmSync(ws, { recursive: true, force: true }));

  it("returns images written since the turn started, not other files", () => {
    const old = path.join(ws, "outputs", "old.png");
    fs.writeFileSync(old, "x");
    fs.utimesSync(old, new Date(1000), new Date(1000));
    fs.writeFileSync(path.join(ws, "outputs", "new.png"), "x");
    fs.writeFileSync(path.join(ws, "outputs", "graph.dot"), "x");
    const found = listWorkspaceImages(ws, 5000).map(f => path.basename(f));
    expect(found).toEqual(["new.png"]);
  });

  it("ignores symlinks leaving the folder", () => {
    const secret = path.join(ws, "secret.png");
    fs.writeFileSync(secret, "x");
    fs.symlinkSync(secret, path.join(ws, "outputs", "link.png"));
    expect(listWorkspaceImages(ws, 0)).toEqual([]);
  });

  it("caps the number of images and is empty without the folder", () => {
    for (let i = 0; i < MAX_IMAGES + 2; i++) {
      fs.writeFileSync(path.join(ws, "outputs", `d${i}.png`), "x");
    }
    expect(listWorkspaceImages(ws, 0)).toHaveLength(MAX_IMAGES);
    expect(listWorkspaceImages(path.join(ws, "missing"), 0)).toEqual([]);
  });
});
