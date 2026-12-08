import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Guards the output of scripts/ui-fonts/build.py: the CSS must point at files that exist, and the
// first-visit tier must still cover what that page shows. New interface copy outside the subsets
// still renders (it falls back to the Fontsource/LXGW slices); rerun build.py to fold it back in.
const root = path.resolve(__dirname, "../..");
const css = readFileSync(path.join(root, "src/app/ui-fonts.css"), "utf8");

type Face = { family: string; file: string | null; ranges: Array<[number, number]> };
const faces: Face[] = [...css.matchAll(/@font-face \{([\s\S]*?)\}/g)].map(([, body]) => ({
  family: body.match(/font-family: "([^"]+)"/)![1],
  file: body.match(/url\("\.\/ui-fonts\/([^"]+)"\)/)?.[1] ?? null,
  ranges: body.match(/unicode-range: ([^;]+);/)![1].split(",").map((part) => {
    const [a, b = a] = part.trim().replace(/^U\+/, "").split("-");
    return [parseInt(a, 16), parseInt(b, 16)] as [number, number];
  }),
}));
// first-visit characters LXGW WenKai 1.250 has no glyph for (none of its slices do either)
const LXGW_LACKS = "";
const covers = (family: string, cp: number) =>
  faces.some((face) => face.family === family && face.ranges.some(([a, b]) => cp >= a && cp <= b));

describe("UI font subsets", () => {
  it("only references font files that exist", () => {
    for (const face of faces.filter((f) => f.file)) {
      expect(existsSync(path.join(root, "src/app/ui-fonts", face.file!)), face.file!).toBe(true);
    }
  });

  it("covers every character a first-time Chinese reader sees, in both CJK families", () => {
    const chars = [...readFileSync(path.join(root, "scripts/ui-fonts/first-visit-chars.txt"), "utf8").trim()];
    const missing = (family: string) => chars.filter((ch) => !covers(family, ch.codePointAt(0)!)).join("");
    expect(missing("Noto Serif SC UI")).toBe("");
    expect(missing("LXGW WenKai UI")).toBe(LXGW_LACKS);
  });

  it("keeps every code point in one tier per family, so the small file is the one fetched", () => {
    for (const family of new Set(faces.map((f) => f.family))) {
      const seen = new Map<number, string>();
      for (const face of faces.filter((f) => f.family === family && f.file)) {
        for (const [a, b] of face.ranges) {
          for (let cp = a; cp <= b; cp++) {
            expect(seen.get(cp), `${family} U+${cp.toString(16)} in ${seen.get(cp)} and ${face.file}`).toBeUndefined();
            seen.set(cp, face.file!);
          }
        }
      }
    }
  });

  it("keeps the English-page characters in tiny tier-0 files", () => {
    for (const ch of ["中", "—", "…"]) {
      const face = faces.find((f) => f.file?.endsWith("-0.woff2") && f.ranges.some(([a, b]) => ch.codePointAt(0)! >= a && ch.codePointAt(0)! <= b));
      expect(face, ch).toBeDefined();
    }
  });
});
