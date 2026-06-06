import * as esbuild from "esbuild";

await esbuild.build({
  entryPoints: ["dist/extension.js"],
  bundle: true,
  outfile: "dist/extension.bundle.cjs",
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: true,
  minify: false,
});
