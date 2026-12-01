import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const configDirectory = dirname(fileURLToPath(import.meta.url));
const tsconfig = JSON.parse(
  readFileSync(resolve(configDirectory, "tsconfig.json"), "utf8"),
) as {
  compilerOptions?: {
    paths?: Record<string, string[]>;
  };
};

const aliases = Object.fromEntries(
  Object.entries(tsconfig.compilerOptions?.paths ?? {}).flatMap(
    ([pattern, targets]) => {
      if (!pattern.endsWith("/*") || !targets[0]?.endsWith("/*")) {
        return [];
      }

      return [
        [
          pattern.slice(0, -2),
          resolve(configDirectory, targets[0].slice(0, -1)),
        ],
      ];
    },
  ),
);

export default defineConfig({
  resolve: { alias: aliases },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/integration/**/*.test.ts"],
    environment: "node",
  },
});
