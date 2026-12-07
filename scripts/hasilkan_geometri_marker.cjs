// Geometri ikon Lucide dari katalog pin frontend untuk perender cetak.
const fs = require("node:fs");
const path = require("node:path");
const dir = path.resolve(__dirname, "../frontend");
const frontend = require("node:module").createRequire(path.join(dir, "package.json"));
const React = frontend("react");
const { renderToStaticMarkup } = frontend("react-dom/server");
const lucide = frontend("lucide-react");

const katalog = fs.readFileSync(path.join(dir, "src/lib/markerPin.js"), "utf8");
const names = katalog.match(/import\s*\{([^}]+)\}\s*from "lucide-react"/)[1];
const imports = Object.fromEntries(names.split(",").map(raw => raw.trim()).filter(Boolean).map(raw => {
  const [name, alias = name] = raw.split(/\s+as\s+/);
  return [alias, name];
}));
const desain = fs.readFileSync(path.join(dir, "src/components/assets/MarkerDesignIcon.jsx"), "utf8");
const bentuk = markup => Array.from(markup.matchAll(/<(path|line|circle|ellipse|polyline|polygon|rect)\s+([^>]+?)\s*\/?>(?:<\/\1>)?/g),
  ([, tag, attrs]) => [tag, Object.fromEntries(Array.from(attrs.matchAll(/([a-zA-Z0-9-]+)="([^"]*)"/g),
    ([, name, value]) => [name, value]).filter(([name]) => name !== "aria-hidden"))]);
const ikon = Object.fromEntries(Array.from(katalog.matchAll(/\["([a-z]+)", "[^"]+", "[^"]+", ([A-Z][A-Za-z0-9]*)\]/g), ([, id, name]) => {
  const html = name === "MarkerDesignIcon" ? desain : renderToStaticMarkup(React.createElement(lucide[imports[name]]));
  return [id, bentuk(html)];
}));
const sumberRambu = fs.readFileSync(path.join(dir, "src/lib/markerRambu.js"), "utf8");
const daun = Object.fromEntries(Array.from(sumberRambu.match(/const SILUET = \{([\s\S]*?)\n\};/)[1]
  .matchAll(/(?:"([^"]+)"|([a-z]+)):\s*"([^"]+)"/g), ([, quoted, name, d]) => [quoted || name, d]));
const warna = Object.fromEntries(Array.from(fs.readFileSync(path.join(dir, "src/lib/warnaAset.js"), "utf8")
  .match(/export const STATUS_COLORS = \{([\s\S]*?)\n\};/)[1].matchAll(/"([^"]+)": "(#[a-f0-9]+)"/g),
  ([, status, hex]) => [status, hex]));
fs.writeFileSync(path.join(dir, "../backend/data/geometri_marker.json"),
  '{\n' + Object.entries({ ikon, daun, warna }).map(([key, values]) =>
    `  "${key}": {\n${Object.entries(values).map(([id, value]) =>
      `    ${JSON.stringify(id)}: ${JSON.stringify(value)}`).join(",\n")}\n  }`).join(",\n") + '\n}\n');
