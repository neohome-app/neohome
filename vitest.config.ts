import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    env: { TZ: "Europe/Paris" }, // les assertions de dates/heures supposent le fuseau de la maison
    exclude: ["**/node_modules/**", ".claude/**", "web/**"],
  },
});
