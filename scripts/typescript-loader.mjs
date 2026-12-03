// Test-only loader for existing extensionless TS imports and Next's server marker.
import { registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import ts from "typescript";
const root = path.resolve(import.meta.dirname, "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only")
      return { url: "data:text/javascript,export {}", shortCircuit: true };
    if (specifier.startsWith("@/"))
      specifier = pathToFileURL(
        path.join(root, "src", specifier.slice(2)),
      ).href;
    if (specifier.startsWith(".") || specifier.startsWith("file:")) {
      const url = new URL(specifier, context.parentURL);
      if (
        !url.pathname.includes("/node_modules/") &&
        !path.extname(url.pathname)
      )
        for (const ext of [".ts", ".tsx"]) {
          const candidate = new URL(url.href + ext);
          if (existsSync(candidate))
            return nextResolve(candidate.href, context);
        }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (/\.(tsx?|mts)$/.test(url)) {
      const source = readFileSync(fileURLToPath(url), "utf8");
      return {
        format: "module",
        source: ts.transpileModule(source, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
            jsx: ts.JsxEmit.ReactJSX,
          },
        }).outputText,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});
