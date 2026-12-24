import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "api-test",
  cacheFolder: ".antelope/cache",
  modules: {
    local: {
      source: { type: "local", path: "." },
      config: {
        publicBaseUrl: "https://api.test.example.com",
        openapi: { title: "api-test", version: "1.2.3" },
        servers: [
          {
            protocol: "http",
            host: "127.0.0.1",
            port: 5010,
          },
        ],
      },
    },
  },
  test: {
    folder: "dist/test",
  },
});
