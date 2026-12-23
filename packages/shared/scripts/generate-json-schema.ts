/** Writes the JSON Schemas that the Python service is tested against. */
import { mkdirSync, writeFileSync } from "node:fs";
import { renderSchemas } from "./render-schemas";

const outDir = new URL("../json-schema/", import.meta.url);
mkdirSync(outDir, { recursive: true });
for (const [name, content] of Object.entries(renderSchemas())) {
  writeFileSync(new URL(name, outDir), content);
  console.log(`json-schema/${name}`);
}
