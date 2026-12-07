import ignore, { type Ignore } from "ignore";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { FileSystem } from "../vfs/vfs";

/**
 * The result of resolving a `dcx check` target.
 *
 * `searched` lists every devcontainer.json candidate path discovery actually checked,
 * in the order tried, so the CLI's exit-2 message can name what it looked at when
 * `targets` comes back empty.
 */
export interface DiscoveryResult {
  readonly targets: readonly string[];
  readonly searched: readonly string[];
}

/**
 * Resolves a `dcx check` target to the devcontainer.json file(s) to lint, in the
 * discovery order from the Dev Container spec.
 *
 * A file target is returned as-is. A directory is searched for
 * `.devcontainer/devcontainer.json`, then `.devcontainer.json`, and the first
 * that exists wins. Failing both, every `.devcontainer/<folder>/devcontainer.json`
 * exactly one level deep is returned.
 *
 * Absence is a normal result, not an exception: the CLI turns an empty `targets`
 * into exit 2, using `searched` to name what it looked at. I/O errors
 * other than a missing path still throw.
 *
 * @param fs Injected rather than constructed, so the LSP discovers through its
 *   own `OverlayFS` and sees unsaved buffers.
 * @param target File or directory, absolute or relative to the working directory.
 * @returns `targets` sorted, empty when no config is found; `searched` is every
 *   candidate path checked along the way.
 */
export async function discoverDevcontainer(
  fs: FileSystem,
  target = process.cwd(),
): Promise<DiscoveryResult> {
  const root = resolve(target);
  const stats = await fs.stat(root);
  if (!stats) return { targets: [], searched: [root] };
  if (stats.kind === "file") return { targets: [root], searched: [root] };

  const searched: string[] = [];

  // Sequential, not Promise.all: the first hit wins, so the second lookup is wasted work.
  for (const candidate of [
    join(root, ".devcontainer", "devcontainer.json"),
    join(root, ".devcontainer.json"),
  ]) {
    searched.push(candidate);
    if (await isFile(fs, candidate)) return { targets: [candidate], searched };
  }

  const dir = join(root, ".devcontainer");
  if ((await fs.stat(dir))?.kind !== "directory") return { targets: [], searched };

  // readDir lists in codepoint order and neither step below reorders, so the result is sorted.
  // searched.push happens synchronously before the await in each map callback, and .map
  // invokes every callback synchronously in order, so push order matches entry order
  // regardless of which isFile call settles first.
  const found = await Promise.all(
    (await fs.readDir(dir))
      .filter((entry) => entry.kind === "directory")
      .map(async (entry) => {
        const candidate = join(dir, entry.name, "devcontainer.json");
        searched.push(candidate);
        return (await isFile(fs, candidate)) ? candidate : undefined;
      }),
  );

  return { targets: found.filter((candidate) => candidate !== undefined), searched };
}

/** A config `--recursive` found, and the directory discovery found it from. */
export interface Target {
  readonly path: string;
  readonly dir: string;
}

/**
 * Every devcontainer.json beneath `root`: `discoverDevcontainer` run in each directory,
 * skipping what `.gitignore` files ignore, from the enclosing repository's root down.
 * Never enters `.git` or `.devcontainer` (discovery already looks inside the latter), or
 * follows a symlink out from under `root`. A directory beneath `root` it isn't allowed to
 * read is passed to `skipped` and left out, as git does; `root` itself still throws.
 */
export async function walk(
  fs: FileSystem,
  root: string,
  skipped: (dir: string, err: Error) => void = () => {},
): Promise<Target[]> {
  const top = resolve(root);
  const realTop = (await fs.realpath(top)) ?? top;
  const found: Target[] = [];
  const seen = new Set<string>();
  const withOwn = async (dir: string, base: string, outer: Ignore) => {
    const own = join(dir, ".gitignore");
    if (!(await isFile(fs, own))) return outer;
    return ignore()
      .add(outer)
      .add(rebase(await fs.readFile(own), slashed(base, dir)));
  };
  async function visit(dir: string, base: string, outer: Ignore) {
    try {
      await enter(dir, base, outer);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (dir === top || (code !== "EACCES" && code !== "EPERM")) throw err;
      skipped(dir, err as Error);
    }
  }
  async function enter(dir: string, base: string, outer: Ignore) {
    // readDir follows symlinks, so a link back up the tree would otherwise loop
    const real = await fs.realpath(dir);
    if (!real || seen.has(real) || !within(realTop, real)) return;
    seen.add(real);
    // a nested repository (a submodule, say) answers only to its own .gitignores
    if (dir !== top && (await fs.stat(join(dir, ".git")))) [base, outer] = [dir, ignore()];
    const rules = await withOwn(dir, base, outer);
    const targets = (await discoverDevcontainer(fs, dir)).targets;
    const entries = await fs.readDir(dir);
    const kept: string[] = [];
    for (const path of targets) {
      // the walk doesn't enter .devcontainer, so its .gitignores are read here
      let near = rules;
      const between = relative(dir, dirname(path)).split(sep).filter(Boolean);
      for (let i = 1; i <= between.length; i++)
        near = await withOwn(join(dir, ...between.slice(0, i)), base, near);
      if (!near.ignores(slashed(base, path))) kept.push(path);
    }
    // only once every read here has worked, so a directory skipped part-way adds nothing
    for (const path of kept) found.push({ path, dir });
    for (const entry of entries) {
      if (entry.kind !== "directory" || entry.name === ".git" || entry.name === ".devcontainer")
        continue;
      const child = join(dir, entry.name);
      if (!rules.ignores(slashed(base, child) + "/")) await visit(child, base, rules);
    }
  }

  const base = await repoRoot(fs, top);
  let rules = ignore();
  const above = base ? relative(base, top).split(sep).filter(Boolean) : [];
  // a walk that starts below the repository root still gets the .gitignores above it
  for (let i = 0; i < above.length; i++)
    rules = await withOwn(join(base!, ...above.slice(0, i)), base!, rules);
  // but a directory named outright is walked even if they ignore it, as a named file is linted
  if (above.length && !rules.ignores(slashed(base!, top) + "/")) await visit(top, base!, rules);
  else await visit(top, top, ignore());
  return found;
}

/** `path` relative to `base`, with `/` separators, as `ignore` wants it. */
const slashed = (base: string, path: string) => relative(base, path).split(sep).join("/");

/** True when `path` is `dir` or beneath it. */
function within(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

/** The nearest directory at or above `dir` holding `.git` (a worktree's is a file). */
async function repoRoot(fs: FileSystem, dir: string): Promise<string | undefined> {
  for (let d = dir; ; d = dirname(d)) {
    if (await fs.stat(join(d, ".git"))) return d;
    if (dirname(d) === d) return undefined;
  }
}

/**
 * A nested .gitignore's patterns, rewritten relative to the repository root (as globby does),
 * so one matcher gets git's precedence: a deeper file's patterns come later and win.
 */
export function rebase(text: string, prefix: string): string[] {
  const lines = text.split(/\r?\n/);
  if (!prefix) return lines;
  // the prefix is a path, not a pattern: its glob characters, and a leading # or !, are literal
  const literal = prefix.replace(/[\\*?[\]]/g, "\\$&").replace(/^[#!]/, "\\$&");
  return lines.flatMap((raw) => {
    // git drops trailing spaces unless they're escaped
    const line = raw.replace(/(?<!\\) +$/, "");
    if (!line.trim() || line.startsWith("#")) return [];
    const negated = line.startsWith("!");
    const pattern = negated ? line.slice(1) : line;
    // a slash anywhere but the end anchors a pattern to its .gitignore; otherwise it
    // matches at any depth beneath it
    const anchored = pattern.replace(/\/$/, "").includes("/");
    const rebased = anchored
      ? `${literal}/${pattern.replace(/^\//, "")}`
      : `${literal}/**/${pattern}`;
    return [(negated ? "!" : "") + rebased];
  });
}

/**
 * True only for a regular file (following symlinks); a directory named
 * `devcontainer.json`, or a path whose parent is a file, is not one.
 *
 * Needs no error handling of its own: `stat` already reports both absence and
 * ENOTDIR as `undefined`, and anything it does reject with is a real I/O
 * failure this function has no business swallowing.
 */
async function isFile(fs: FileSystem, path: string): Promise<boolean> {
  return (await fs.stat(path))?.kind === "file";
}
