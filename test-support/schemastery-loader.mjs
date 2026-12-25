import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const scope = process.env.DSH_ASAR_SCOPE ?? (process.env.DSH_INSTALL_DIR ? path.resolve(process.env.DSH_INSTALL_DIR, "..") : undefined);
if (!scope) {
  throw new Error("需要 DSH_INSTALL_DIR 或 DSH_ASAR_SCOPE 指向已安装 DSH 的 @deepseek-ai 包目录");
}
const schemaUrl = pathToFileURL(path.join(scope, "schemastery/lib/index.mjs")).href;
const cosmokitUrl = pathToFileURL(path.join(scope, "cosmokit/lib/index.js")).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@deepseek-ai/schemastery") return { url: schemaUrl, shortCircuit: true };
    if (specifier === "@deepseek-ai/cosmokit") return { url: cosmokitUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
