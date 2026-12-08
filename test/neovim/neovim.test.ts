import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const repo = join(import.meta.dir, "..", "..");
const harness = join(import.meta.dir, "attach.lua");
const nvim = Bun.which("nvim");

interface Attach {
  decided: boolean;
  clients: number;
  root: string | null;
  filetype: string;
  codes: string[];
}

function project(files: Record<string, string>, git = true): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dcx-nvim-")));
  if (git) mkdirSync(join(dir, ".git"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

async function run(file: string, env: Record<string, string> = {}): Promise<Attach> {
  const proc = Bun.spawn([nvim!, "--clean", "--headless", "-l", harness], {
    cwd: dirname(file),
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DCX_REPO: repo,
      DCX_CMD: JSON.stringify([process.execPath, join(repo, "index.ts"), "serve", "--stdio"]),
      DCX_FILE: file,
      ...env,
    },
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`nvim exited ${code}: ${err}`);
  return JSON.parse(out.trim().split("\n").at(-1)!);
}

const TYPO = '{ "image": "x", "postCreateComand": "y" }';

test.skipIf(!nvim)(
  "a typo in .devcontainer/devcontainer.json is reported, rooted at the git root",
  async () => {
    const dir = project({ ".devcontainer/devcontainer.json": TYPO });
    const r = await run(join(dir, ".devcontainer/devcontainer.json"), {
      DCX_WAIT_DIAGNOSTICS: "1",
    });
    expect(r.clients).toBe(1);
    expect(r.root).toBe(dir);
    expect(r.codes).toContain("schema/unknown-property");
  },
  40_000,
);

test.skipIf(!nvim)(
  "a root-level .devcontainer.json attaches, rooted at its own directory without git",
  async () => {
    const dir = project({ "app/.devcontainer.json": TYPO }, false);
    const r = await run(join(dir, "app/.devcontainer.json"));
    expect(r.clients).toBe(1);
    expect(r.root).toBe(join(dir, "app"));
  },
  30_000,
);

test.skipIf(!nvim)(
  "a root-level .devcontainer.json ignores a .devcontainer/ folder above it",
  async () => {
    const dir = project(
      { ".devcontainer/devcontainer.json": TYPO, "app/.devcontainer.json": TYPO },
      false,
    );
    const r = await run(join(dir, "app/.devcontainer.json"));
    expect(r.root).toBe(join(dir, "app"));
  },
  30_000,
);

test.skipIf(!nvim)(
  "a nested .devcontainer/python/devcontainer.json roots above .devcontainer without git",
  async () => {
    const dir = project({ ".devcontainer/python/devcontainer.json": TYPO }, false);
    const r = await run(join(dir, ".devcontainer/python/devcontainer.json"));
    expect(r.clients).toBe(1);
    expect(r.root).toBe(dir);
  },
  30_000,
);

test.skipIf(!nvim)(
  "a devcontainer.json remapped to jsonc still attaches",
  async () => {
    const dir = project({ ".devcontainer/devcontainer.json": TYPO });
    const r = await run(join(dir, ".devcontainer/devcontainer.json"), { DCX_FILETYPE: "jsonc" });
    expect(r.filetype).toBe("jsonc");
    expect(r.clients).toBe(1);
  },
  30_000,
);

test.skipIf(!nvim)(
  "package.json and devcontainer-lock.json never start dcx",
  async () => {
    const dir = project({
      "package.json": "{}",
      ".devcontainer/devcontainer.json": TYPO,
      ".devcontainer/devcontainer-lock.json": "{}",
    });
    for (const file of ["package.json", ".devcontainer/devcontainer-lock.json"]) {
      const r = await run(join(dir, file));
      expect(r.filetype).toBe("json");
      expect(r.decided).toBe(true);
      expect(r.root).toBeNull();
      expect(r.clients).toBe(0);
    }
  },
  60_000,
);
