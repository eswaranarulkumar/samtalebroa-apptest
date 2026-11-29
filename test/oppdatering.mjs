// Prøver at Samtalebroa oppdaterer seg selv. Tre testbygg med samme nøkkel (kode 1, 2 og 3) og en liten lokal tjener.
//   node oppdatering-emulator.mjs <mappe med a.apk, b.apk og c.apk>
// Forløp: a er installert med adb. Oppdateringen til b må en voksen bekrefte (Android stoler ikke på adb som installatør).
// Siden b er installert av appen selv, skal oppdateringen til c skje uten at noen trykker.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const PKG = "no.samtalebroa.app";
const dir = process.argv[2];
const OUT = "../diagnostic";
mkdirSync(OUT, { recursive: true });
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: args[0] === "install" ? 180000 : 60000 }).trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const step = (text) => console.log(`\n== ${text}`);
let shots = 0;
const shot = (name) => {
  try {
    writeFileSync(`${OUT}/${String(++shots).padStart(2, "0")}-${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024, timeout: 30000 }));
  } catch (failed) {
    console.log("Skjermbilde mislyktes:", failed.message);
  }
};
async function until(what, check, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Ventet forgjeves på: ${what}`);
    await sleep(500);
  }
}
const notes = () => adb("logcat", "-d", "-s", "SamtalebroaTest:I").split("\n").map((line) => line.replace(/^.*SamtalebroaTest: /, ""));
const lastNote = (prefix) => notes().filter((line) => line.startsWith(`${prefix} `)).pop()?.slice(prefix.length + 1);
function tapMark(name) {
  const at = lastNote(name);
  if (!at) throw new Error(`Appen har ikke sagt hvor «${name}» ligger`);
  const [x, y] = at.split(" ");
  adb("shell", "input", "tap", x, y);
}
function screen() {
  for (let i = 0; i < 8; i++) {
    try {
      adb("shell", "uiautomator", "dump", "/sdcard/window.xml");
      return adb("shell", "cat", "/sdcard/window.xml");
    } catch {
      // Skjermen var i bevegelse. Prøv igjen.
    }
  }
  throw new Error("Fikk ikke lest skjermen");
}
async function typePin(pin) {
  await sleep(1500);
  for (const digit of pin) {
    for (let attempt = 0; ; attempt++) {
      const before = notes().length;
      tapMark(`tast-${digit}`);
      let taken = false;
      for (let i = 0; i < 8 && !taken; i++) {
        await sleep(250);
        taken = notes().slice(before).some((line) => line.startsWith("pin-tall "));
      }
      if (taken) break;
      if (attempt >= 6) throw new Error(`Tallet ${digit} ble ikke tatt imot`);
    }
  }
}
const versionCode = () => /versionCode=(\d+)/.exec(adb("shell", "dumpsys", "package", PKG))?.[1];

// Den lille tjeneren: versjon.json, appfilene, og en tom side der appen vil vise nettappen.
let latest = {};
const files = Object.fromEntries(["a", "b", "c"].map((n) => [n, readFileSync(join(dir, `${n}.apk`))]));
createServer((request, response) => {
  const path = new URL(request.url, "http://x").pathname;
  if (path === "/install/versjon.json") return response.end(JSON.stringify(latest));
  const file = /^\/install\/([abc])\.apk$/.exec(path);
  if (file) return response.end(files[file[1]]);
  response.setHeader("content-type", "text/html");
  response.end("<!doctype html><title>Samtalebroa</title><p>Prøve</p>");
}).listen(3000, "127.0.0.1");
const publish = (code, name, letter) => {
  latest = { kode: code, navn: name, fil: `${letter}.apk`, sha256: createHash("sha256").update(files[letter]).digest("hex") };
};

async function main() {
  step("Versjon 1 installeres, PIN-kode velges og tilgangen slås på");
  try {
    adb("uninstall", PKG);
  } catch {
    // Appen var ikke installert.
  }
  console.log(adb("install", join(dir, "a.apk")));
  adb("reverse", "tcp:3000", "tcp:3000");
  adb("shell", "appops", "set", PKG, "REQUEST_INSTALL_PACKAGES", "allow");
  adb("shell", "settings", "put", "secure", "enabled_accessibility_services", `${PKG}/${PKG}.Guard`);
  adb("shell", "settings", "put", "secure", "accessibility_enabled", "1");
  adb("logcat", "-b", "all", "-c");
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
  await until("PIN-skjermen", () => lastNote("pin-tittel") === "Velg en PIN-kode for voksne" && Boolean(lastNote("tast-1")), 60);
  await typePin("1234");
  await until("gjenta koden", () => lastNote("pin-tittel") === "Tast koden en gang til");
  await typePin("1234");
  await until("de voksnes side", () => Boolean(lastNote("oppdater-knapp")), 30);
  adb("shell", "input", "keyevent", "4");
  if (versionCode() !== "1") throw new Error(`Forventet versjon 1, fant ${versionCode()}`);

  step("Versjon 2 legges ut. Appen sier fra, og en voksen oppdaterer");
  publish(2, "0.0-b", "b");
  adb("shell", "input", "keyevent", "3");
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
  await until("at appen finner versjon 2", () => notes().includes("nyeste versjon 2"), 60);
  await until("meldingen om ny versjon", () => (lastNote("melding:") ?? "").includes("Versjon 0.0-b"), 30);
  shot("melding-om-ny-versjon");
  const mark = notes().length;
  tapMark("melding");
  await until("PIN-skjermen", () => notes().slice(mark).includes("pin-tittel PIN-kode for voksne"));
  await typePin("1234");
  await until("oppdateringsknappen", () => notes().slice(mark).some((line) => line.startsWith("oppdater-knapp ")));
  await sleep(800);
  tapMark("oppdater-knapp");
  await until("Androids spørsmål", () => notes().includes("oppdatering svar -1"), 60);
  await sleep(1500);
  shot("androids-sporsmal");
  const dialog = [...screen().matchAll(/<node [^>]*>/g)].map((m) => m[0]).find((n) => /text="update"/i.test(n));
  if (!dialog) throw new Error("Fant ikke Androids oppdateringsknapp");
  const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(dialog).slice(1).map(Number);
  adb("shell", "input", "tap", String((x1 + x2) >> 1), String((y1 + y2) >> 1));
  await until("versjon 2", () => versionCode() === "2", 90);
  console.log(`Installert av: ${adb("shell", "pm", "list", "packages", "-i", PKG)}`);

  step("Versjon 3 legges ut. Appen oppdaterer seg selv uten at noen trykker");
  await sleep(5000);
  publish(3, "0.0-c", "c");
  // Appen ser etter ny versjon når den åpnes. Så går barnet videre til noe annet, og appen oppdaterer seg selv.
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
  await until("at appen finner versjon 3", () => notes().includes("nyeste versjon 3"), 60);
  adb("shell", "input", "keyevent", "3");
  let silent = false;
  await until("at appen oppdaterer seg selv", () => (silent = versionCode() === "3") || notes().some((line) => line.startsWith("oppdaterte selv, svar ") && !line.endsWith(" 0")), 180).catch(() => {});
  shot(silent ? "oppdatert-selv" : "kunne-ikke-selv");
  console.log(`Appens egne notater om oppdatering: ${notes().filter((line) => /oppdater/.test(line)).slice(-6).join(" | ")}`);
  if (!silent) throw new Error("Appen oppdaterte seg ikke selv til versjon 3");
  console.log("\nBESTÅTT: versjon 1 → 2 med en voksen som bekrefter, og versjon 2 → 3 uten at noen trykket.");
}

main().then(
  () => process.exit(0),
  (failed) => {
    console.error("\nFEILET:", failed.message);
    shot("feil");
    try {
      console.log("Appens egne notater:\n  " + notes().slice(-30).join("\n  "));
    } catch {
      // Uten notater holder resten.
    }
    process.exit(1);
  },
);
