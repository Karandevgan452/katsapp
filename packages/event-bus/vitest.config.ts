import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["src/**/*.spec.ts"],
          exclude: ["src/**/*.int.spec.ts", "src/**/*.e2e.spec.ts"]
        }
      },
      {
        test: {
          name: "integration",
          include: ["src/**/*.int.spec.ts"],
          testTimeout: 30000
        }
      }
    ]
  }
});
