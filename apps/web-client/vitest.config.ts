import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic"
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "jsdom",
          setupFiles: ["./src/__tests__/setup.ts"],
          include: ["src/**/*.spec.ts", "src/**/*.spec.tsx"],
          exclude: ["src/**/*.int.spec.ts", "src/**/*.e2e.spec.ts"]
        }
      },
      {
        extends: true,
        test: {
          name: "integration",
          environment: "node",
          setupFiles: ["./src/__tests__/setup-int.ts"],
          include: ["src/**/*.int.spec.ts"],
          testTimeout: 30000
        }
      }
    ]
  }
});
