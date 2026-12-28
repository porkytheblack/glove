// Runs the executor straight from its TypeScript source, for this package's
// own tests. The published package starts `executor-child.js` itself. Node
// strips the types; all that is missing is that the source imports its
// neighbours by the names they will have once built.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    const source = context.parentURL?.endsWith(".ts") && specifier.startsWith(".") && specifier.endsWith(".js");
    return next(source ? `${specifier.slice(0, -3)}.ts` : specifier, context);
  },
});

await import("./executor-child.ts");
