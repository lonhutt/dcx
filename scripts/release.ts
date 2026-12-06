#!/usr/bin/env bun
/** Builds a standalone dcx for every platform, plus SHA256SUMS, into dist/release: `bun scripts/release.ts`. */
import { $ } from "bun";
import { join } from "node:path";

export const TARGETS = [
  "bun-linux-x64",
  "bun-linux-arm64",
  "bun-linux-x64-musl",
  "bun-linux-arm64-musl",
  "bun-darwin-x64",
  "bun-darwin-arm64",
  "bun-windows-x64",
  "bun-windows-arm64",
] as const;

/** `bun-windows-x64` → `dcx-windows-x64.exe`. */
export function assetName(target: string): string {
  const name = target.replace(/^bun-/, "dcx-");
  return target.startsWith("bun-windows-") ? `${name}.exe` : name;
}

/** The same lines `sha256sum` prints, so `sha256sum -c` can check them. */
export function sha256sums(files: { name: string; bytes: Uint8Array }[]): string {
  return [...files]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map((f) => `${new Bun.CryptoHasher("sha256").update(f.bytes).digest("hex")}  ${f.name}\n`)
    .join("");
}

/** The package directories a metafile's inputs come from: `node_modules/a/x.js` → `node_modules/a`. */
export function bundledPackageDirs(inputs: string[]): string[] {
  // greedy, so a nested node_modules resolves to the innermost package
  const dirs = inputs.flatMap((p) => p.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1] ?? []);
  return [...new Set(dirs)].sort();
}

interface Pkg {
  name: string;
  version: string;
  license?: string;
}

const npmPurl = (p: Pkg) => `pkg:npm/${p.name.replace(/^@/, "%40")}@${p.version}`;

/** A CycloneDX SBOM for a binary: the packages bundled into it, and the Bun runtime it embeds. */
export function cyclonedx(dcx: Pkg, bundled: Pkg[], bun: string) {
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      component: { type: "application", name: dcx.name, version: dcx.version, purl: npmPurl(dcx) },
    },
    components: [
      ...bundled.map((p) => ({
        type: "library",
        name: p.name,
        version: p.version,
        purl: npmPurl(p),
        ...(p.license && { licenses: [{ expression: p.license }] }),
      })),
      {
        type: "platform",
        name: "bun",
        version: bun,
        purl: `pkg:github/oven-sh/bun@bun-v${bun}`,
        licenses: [{ expression: "MIT" }],
      },
    ],
  };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const out = join(root, "dist", "release");
  // every target bundles the same modules, so the last build's metafile describes them all
  const metafile = join(root, "dist", "release-meta.json");
  const commit = (await $`git rev-parse --short HEAD`.cwd(root).nothrow().text()).trim() || "dev";
  const date = new Date().toISOString().slice(0, 10);
  await $`rm -rf ${out}`;

  // one at a time: each target downloads its own Bun runtime first
  const files = [];
  for (const target of TARGETS) {
    const outfile = join(out, assetName(target));
    await $`bun build ./index.ts --compile --minify --sourcemap --bytecode --target=${target} --define DCX_COMMIT=${`'${commit}'`} --define DCX_BUILD_DATE=${`'${date}'`} --metafile=${metafile} --outfile ${outfile}`.cwd(
      root,
    );
    // --compile embeds the sourcemap; the loose .map would just end up in the release
    await $`rm -f ${outfile}.map`;
    files.push({ name: assetName(target), bytes: await Bun.file(outfile).bytes() });
  }

  const { inputs } = await Bun.file(metafile).json();
  const read = (dir: string): Promise<Pkg> => Bun.file(join(root, dir, "package.json")).json();
  const bundled = await Promise.all(bundledPackageDirs(Object.keys(inputs)).map(read));
  const bom = JSON.stringify(cyclonedx(await read("."), bundled, Bun.version), null, 2) + "\n";
  await Bun.write(join(out, "dcx.cdx.json"), bom);
  files.push({ name: "dcx.cdx.json", bytes: new TextEncoder().encode(bom) });
  await Bun.write(join(out, "SHA256SUMS"), sha256sums(files));
}
