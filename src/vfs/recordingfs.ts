import { resolve } from "node:path";
import type { DirEntry, FileSystem, Stats } from "./vfs";

/**
 * A {@link FileSystem} that notes every path asked about, found or not, so the LSP
 * knows which open configs an edit to some other file can affect.
 */
export class RecordingFS implements FileSystem {
  private readonly base: FileSystem;
  private readonly seen = new Set<string>();

  constructor(base: FileSystem) {
    this.base = base;
  }

  /** Every path read, stat'ed, listed or resolved so far, as `resolve()` spells it. */
  get paths(): ReadonlySet<string> {
    return this.seen;
  }

  readFile(path: string): Promise<string> {
    this.seen.add(resolve(path));
    return this.base.readFile(path);
  }

  stat(path: string): Promise<Stats | undefined> {
    this.seen.add(resolve(path));
    return this.base.stat(path);
  }

  readDir(path: string): Promise<DirEntry[]> {
    this.seen.add(resolve(path));
    return this.base.readDir(path);
  }

  realpath(path: string): Promise<string | undefined> {
    this.seen.add(resolve(path));
    return this.base.realpath(path);
  }
}
