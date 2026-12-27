import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

/** Metin dosyalarının .br ve .gz kopyalarını derlemede üretir; panel sunucusu istek anında sıkıştırma yapmaz. */
function precompress(): Plugin {
  let outDir = "";
  return {
    name: "xudbin-precompress",
    apply: "build",
    configResolved: (c) => void (outDir = path.resolve(c.root, c.build.outDir)),
    closeBundle() {
      for (const file of fs.readdirSync(outDir, { recursive: true, encoding: "utf8" })) {
        if (!/\.(?:js|css|html|svg|json)$/.test(file)) continue;
        const full = path.join(outDir, file);
        const data = fs.readFileSync(full);
        if (data.length < 1024) continue;
        fs.writeFileSync(`${full}.br`, brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
        fs.writeFileSync(`${full}.gz`, gzipSync(data, { level: 9 }));
      }
    },
  };
}

export default defineConfig({
  // Demo, panel sunucusu olmadan yayınlanır; kopyalara ihtiyacı yok.
  plugins: [react(), tailwindcss(), ...(process.env.VITE_DEMO === "1" ? [] : [precompress()])],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    port: 5173,
    proxy: { "/api": { target: process.env.XUDBIN_API ?? "http://localhost:3000", changeOrigin: false } },
  },
});
