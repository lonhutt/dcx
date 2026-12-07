import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { DiskFS } from "../vfs/diskfs";
import type { FileSystem } from "../vfs/vfs";
import { OverlayFS } from "../vfs/overlayfs";
import { discoverDevcontainer, walk } from "./discovery";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

/** Creates a temp project containing `files` (paths relative to its root) and returns the root. */
function project(...files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "dcx-discovery-"));
  roots.push(root);
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "{}");
  }
  return root;
}

const disk = new DiskFS();

test.each([
  [
    "prefers .devcontainer/devcontainer.json over every other location",
    ".devcontainer/devcontainer.json",
  ],
  ["falls back to .devcontainer.json before subfolders", ".devcontainer.json"],
])("%s", async (_, winner) => {
  const all = [
    ".devcontainer/devcontainer.json",
    ".devcontainer.json",
    ".devcontainer/a/devcontainer.json",
  ];
  const root = project(...all.slice(all.indexOf(winner)));
  expect((await discoverDevcontainer(disk, root)).targets).toEqual([join(root, winner)]);
});

test("returns every one-level subfolder config, sorted, and ignores deeper ones", async () => {
  const root = project(
    ".devcontainer/b/devcontainer.json",
    ".devcontainer/a/devcontainer.json",
    ".devcontainer/c/deep/devcontainer.json",
  );
  expect((await discoverDevcontainer(disk, root)).targets).toEqual([
    join(root, ".devcontainer/a/devcontainer.json"),
    join(root, ".devcontainer/b/devcontainer.json"),
  ]);
});

test("a repo with three nested configs lints all three", async () => {
  const root = project(
    ".devcontainer/a/devcontainer.json",
    ".devcontainer/b/devcontainer.json",
    ".devcontainer/c/devcontainer.json",
  );
  expect((await discoverDevcontainer(disk, root)).targets).toEqual([
    join(root, ".devcontainer/a/devcontainer.json"),
    join(root, ".devcontainer/b/devcontainer.json"),
    join(root, ".devcontainer/c/devcontainer.json"),
  ]);
});

test("skips a directory named devcontainer.json", async () => {
  const root = project(".devcontainer/devcontainer.json/placeholder", ".devcontainer.json");
  expect((await discoverDevcontainer(disk, root)).targets).toEqual([
    join(root, ".devcontainer.json"),
  ]);
});

test("returns a file target as-is", async () => {
  const root = project("configs/custom.json");
  const result = await discoverDevcontainer(disk, join(root, "configs/custom.json"));
  expect(result.targets).toEqual([join(root, "configs/custom.json")]);
  expect(result.searched).toEqual([join(root, "configs/custom.json")]);
});

test("returns no targets when nothing is found, and names the target itself when it doesn't exist", async () => {
  const root = project("README.md");
  const missing = join(root, "missing");

  const noConfig = await discoverDevcontainer(disk, root);
  expect(noConfig.targets).toEqual([]);
  expect(noConfig.searched).toEqual([
    join(root, ".devcontainer", "devcontainer.json"),
    join(root, ".devcontainer.json"),
  ]);

  const noTarget = await discoverDevcontainer(disk, missing);
  expect(noTarget.targets).toEqual([]);
  expect(noTarget.searched).toEqual([missing]);
});

test("treats a .devcontainer file as absent rather than throwing", async () => {
  const root = project(".devcontainer");
  const result = await discoverDevcontainer(disk, root);
  expect(result.targets).toEqual([]);
  expect(result.searched).toEqual([
    join(root, ".devcontainer", "devcontainer.json"),
    join(root, ".devcontainer.json"),
  ]);
});

test("not finding a subfolder config still lists every subfolder candidate searched", async () => {
  const root = project(".devcontainer/a/placeholder", ".devcontainer/b/placeholder");
  const result = await discoverDevcontainer(disk, root);
  expect(result.targets).toEqual([]);
  expect(result.searched).toEqual([
    join(root, ".devcontainer", "devcontainer.json"),
    join(root, ".devcontainer.json"),
    join(root, ".devcontainer", "a", "devcontainer.json"),
    join(root, ".devcontainer", "b", "devcontainer.json"),
  ]);
});

// The reason discovery takes a FileSystem at all: in the LSP a config can exist
// only as an unsaved buffer, and discovery still has to find it.
test("finds a config that exists only as an overlay buffer", async () => {
  const root = project(".devcontainer/placeholder");
  const overlay = new OverlayFS(disk);
  const path = join(root, ".devcontainer", "devcontainer.json");
  overlay.set(path, "{}");
  expect((await discoverDevcontainer(overlay, root)).targets).toEqual([path]);
});

test("a buffer does not resurrect a config deleted from disk", async () => {
  const root = project(".devcontainer/devcontainer.json");
  const overlay = new OverlayFS(disk);
  await overlay.readFile(join(root, ".devcontainer", "devcontainer.json"));
  rmSync(join(root, ".devcontainer", "devcontainer.json"));
  expect((await discoverDevcontainer(overlay, root)).targets).toEqual([]);
});

describe("walk", () => {
  const found = async (root: string) =>
    (await walk(disk, root)).map((t) => relative(root, t.path).split(sep).join("/"));

  test("runs spec discovery in every directory, at any depth", async () => {
    const root = project(
      ".devcontainer.json",
      "a/.devcontainer/devcontainer.json",
      "a/.devcontainer.json",
      "a/b/c/.devcontainer/x/devcontainer.json",
      "a/b/c/.devcontainer/y/devcontainer.json",
    );
    expect(await found(root)).toEqual([
      ".devcontainer.json",
      "a/.devcontainer/devcontainer.json",
      "a/b/c/.devcontainer/x/devcontainer.json",
      "a/b/c/.devcontainer/y/devcontainer.json",
    ]);
  });

  test("skips what .gitignore ignores; a deeper .gitignore and negations win", async () => {
    const root = project(
      "node_modules/pkg/.devcontainer.json",
      "packages/skip/.devcontainer.json",
      "packages/keep/.devcontainer.json",
      "build/.devcontainer.json",
      "sub/build/.devcontainer.json",
      ".git/x/.devcontainer.json",
    );
    writeFileSync(join(root, ".gitignore"), "node_modules/\npackages/*\n!packages/keep\nbuild/\n");
    writeFileSync(join(root, "sub", ".gitignore"), "!build/\n");
    expect(await found(root)).toEqual([
      "packages/keep/.devcontainer.json",
      "sub/build/.devcontainer.json",
    ]);
  });

  test("from below the repository root, the .gitignores above still apply", async () => {
    const root = project(
      "packages/a/.devcontainer.json",
      "packages/a/node_modules/x/.devcontainer.json",
      "packages/a/dist/.devcontainer.json",
    );
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".gitignore"), "node_modules/\n");
    writeFileSync(join(root, "packages", ".gitignore"), "/a/dist/\n");
    expect(await found(join(root, "packages"))).toEqual(["a/.devcontainer.json"]);
  });

  test("a directory named outright is walked even if a .gitignore above ignores it", async () => {
    const root = project("build/p/.devcontainer.json");
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".gitignore"), "build/\n");
    expect(await found(join(root, "build"))).toEqual(["p/.devcontainer.json"]);
  });

  test("a nested .gitignore works in a directory with glob characters, # or ! in its name", async () => {
    const root = project(
      "app/[slug]/dist/.devcontainer.json",
      "#tmp/dist/.devcontainer.json",
      "!x/dist/.devcontainer.json",
      "!x/keep/.devcontainer.json",
    );
    for (const dir of ["app/[slug]", "#tmp", "!x"])
      writeFileSync(join(root, dir, ".gitignore"), "dist/\n");
    expect(await found(root)).toEqual(["!x/keep/.devcontainer.json"]);
  });

  test("trailing spaces don't anchor a nested pattern", async () => {
    const root = project("sub/x/node_modules/.devcontainer.json");
    writeFileSync(join(root, "sub", ".gitignore"), "node_modules/  \n");
    expect(await found(root)).toEqual([]);
  });

  test("a nested repository answers only to its own .gitignores", async () => {
    const root = project("vendor/lib/.devcontainer.json", "vendor/lib/dist/.devcontainer.json");
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, "vendor", "lib", ".git"));
    writeFileSync(join(root, ".gitignore"), "*.json\n");
    writeFileSync(join(root, "vendor", "lib", ".gitignore"), "dist/\n");
    expect(await found(root)).toEqual(["vendor/lib/.devcontainer.json"]);
  });

  test("a symlink out of the tree isn't followed", async () => {
    const root = project("a/.devcontainer.json");
    const outside = project("b/.devcontainer.json");
    try {
      symlinkSync(outside, join(root, "out"), "junction");
    } catch {
      return; // creating symlinks needs privileges on some Windows runners
    }
    expect(await found(root)).toEqual(["a/.devcontainer.json"]);
  });

  test("a directory it may not read is skipped and reported; the rest is still found", async () => {
    const root = project("a/.devcontainer.json", "locked/.devcontainer.json");
    const fs: FileSystem = {
      ...disk,
      stat: (p) => disk.stat(p),
      realpath: (p) => disk.realpath(p),
      readFile: (p) => disk.readFile(p),
      readDir: (p) =>
        p === join(root, "locked")
          ? Promise.reject(Object.assign(new Error("permission denied"), { code: "EACCES" }))
          : disk.readDir(p),
    };
    const skipped: string[] = [];
    const targets = await walk(fs, root, (dir) => skipped.push(dir));
    expect(targets.map((t) => relative(root, t.path))).toEqual([join("a", ".devcontainer.json")]);
    expect(skipped).toEqual([join(root, "locked")]);
    await expect(walk(fs, join(root, "locked"))).rejects.toThrow("permission denied");
  });

  test("a .gitignore inside .devcontainer applies to the configs there", async () => {
    const root = project(
      "p/.devcontainer/local/devcontainer.json",
      "p/.devcontainer/shared/devcontainer.json",
    );
    writeFileSync(join(root, "p", ".devcontainer", ".gitignore"), "local/\n");
    expect(await found(root)).toEqual(["p/.devcontainer/shared/devcontainer.json"]);
  });

  test("a symlink back up the tree doesn't loop", async () => {
    const root = project("a/.devcontainer.json");
    try {
      symlinkSync(root, join(root, "a", "up"), "junction");
    } catch {
      return; // creating symlinks needs privileges on some Windows runners
    }
    expect(await found(root)).toEqual(["a/.devcontainer.json"]);
  });
});
