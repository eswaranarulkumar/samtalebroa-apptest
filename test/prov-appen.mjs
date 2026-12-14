// Prøver Samtalebroa for Android i en emulator, mot en lokal nettapp og lokal database.
// Kjøres fra webapp/ (der Playwright er installert): node scripts/skall-emulator.mjs <apk> [utgivelse]
// Med «utgivelse» prøves appen slik den lastes ned: mot samtalebroa.no, med vanlig tid og uten innlogging.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const PKG = "no.samtalebroa.app";
const BASE = "http://127.0.0.1:3000";
const MAILPIT = "http://127.0.0.1:54324";
const OUT = "../diagnostic";
const apk = process.argv[2];
const release = process.argv[3] === "utgivelse";
mkdirSync(OUT, { recursive: true });

// Ingen kommando til emulatoren får henge: da stopper testen med beskjed i stedet for å gå tom for tid.
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: (args[0] === "install" ? 180000 : 60000) * SLOW }).trim();
// Uten maskinvareakselerasjon går emulatoren mye saktere. TREG ganger opp ventetidene (for eksempel TREG=8).
const SLOW = Math.max(1, Number(process.env.TREG ?? 1));
// Hvor mye fortere tiden går i testbygget (samme tall som appen ble bygget med).
const SPEED = Math.max(1, Number(process.env.TIME_SPEED ?? 20));
// Uten nett fra emulatoren kan ikke den ferdige appen vise samtalebroa.no. Da prøves bare det appen gjør selv.
const OFFLINE = process.env.UTEN_NETT === "1";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const step = (text) => console.log(`\n== ${text}`);
let shots = 0;
const shot = (name) => {
  try {
    writeFileSync(`${OUT}/${String(++shots).padStart(2, "0")}-${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024, timeout: 30000 * SLOW }));
  } catch (failed) {
    console.log("Skjermbilde mislyktes:", failed.message);
  }
};

/** Vinduene appen legger over andre apper har hvert sitt navn. */
const overlay = (title) => adb("shell", "dumpsys", "window", "windows").includes(title);
async function until(what, check, seconds = 30) {
  const end = Date.now() + seconds * 1000 * SLOW;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Ventet forgjeves på: ${what}`);
    await sleep(500);
  }
}

/** Skjermens innhold slik Android beskriver det. */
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
/**
 * Appen skriver selv hvor knappene i PIN-skjermen og øvepausen ligger, og hva PIN-skjermen sier.
 * `uiautomator dump` kan ikke brukes der: det slår av tilgjengelighetstjenester mens det leser, og da forsvinner vinduene.
 */
const notes = () => adb("logcat", "-d", "-s", "SamtalebroaTest:I").split("\n").map((line) => line.replace(/^.*SamtalebroaTest: /, ""));
const lastNote = (prefix) => notes().filter((line) => line.startsWith(`${prefix} `)).pop()?.slice(prefix.length + 1);
function tapMark(name) {
  const at = lastNote(name);
  if (!at) throw new Error(`Appen har ikke sagt hvor «${name}» ligger`);
  const [x, y] = at.split(" ");
  adb("shell", "input", "tap", x, y);
}
async function typePin(pin) {
  await sleep(1500);
  for (let restart = 0; ; restart++) {
    let ok = true;
    for (let i = 0; i < pin.length && ok; i++) {
      // Appen sier fra for hvert tall den tar imot. Et trykk som ikke kom fram, gjentas.
      let count = null;
      for (let attempt = 0; count === null; attempt++) {
        const before = notes().length;
        tapMark(`tast-${pin[i]}`);
        for (let wait = 0; wait < 8 && count === null; wait++) {
          await sleep(250);
          const said = notes().slice(before).filter((line) => line.startsWith("pin-tall "));
          if (said.length) count = Number(said[0].slice(9));
        }
        if (count === null) {
          if (focus().includes("Not Responding")) adb("shell", "am", "broadcast", "-a", "android.intent.action.CLOSE_SYSTEM_DIALOGS");
          if (attempt >= 6) throw new Error(`Tallet ${pin[i]} ble ikke tatt imot`);
        }
      }
      // Ble skjermen tegnet på nytt underveis, stemmer ikke antallet. Da tømmes feltet, og koden tastes forfra.
      if (count !== i + 1) {
        ok = false;
        for (let n = 0; n < count; n++) {
          tapMark("tast-slett");
          await sleep(300);
        }
      }
    }
    if (ok) return;
    if (restart >= 3) throw new Error("PIN-skjermen ble tegnet på nytt gang på gang");
    await sleep(1000);
  }
}
const focus = () => adb("shell", "dumpsys", "window", "displays").split("\n").filter((line) => line.includes("mCurrentFocus") || line.includes("mFocusedApp")).join(" ");


/** Trykker på knappen på skjermen med tekst som passer (for eksempel Androids egne dialoger). */
function tapMatch(pattern) {
  const nodes = [...screen().matchAll(/<node [^>]*>/g)].map((m) => m[0]);
  const node = nodes.find((n) => pattern.test(/text="([^"]*)"/.exec(n)?.[1] ?? ""));
  if (!node) throw new Error(`Fant ikke ${pattern} på skjermen: ${nodes.map((n) => /text="([^"]*)"/.exec(n)?.[1]).filter(Boolean).join(" | ").slice(0, 600)}`);
  const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node).slice(1).map(Number);
  adb("shell", "input", "tap", String((x1 + x2) >> 1), String((y1 + y2) >> 1));
}
// Om appen er administrator, ser vi av de voksnes side: den sier det selv. Android nekter dessuten å slette appen (sjekkes under).
const adminShown = () => /Appen kan ikke slettes uten en voksen/.test(screen());
const adminOffShown = () => /Slå på beskyttelsen mot sletting|Appen kan slettes uten PIN-kode/.test(screen());

// En midlertidig prøvekonto (finnes bare mens appen prøves). Uten den hoppes «Vis på nettbrettet» over.
let KONTO = null;
try {
  KONTO = JSON.parse(readFileSync("konto.json", "utf8"));
} catch {
  // Ingen konto: resten av prøven går som før.
}
const DATA = "https://xmyekznglhelfwturyml.supabase.co";
const DATA_KEY = "sb_publishable_KeA72yEMO5uYGDZKlcrklw_YsawaKir";

/** Midten av en rute på skjermen, funnet på klasse eller tekst. */
function center(node) {
  const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node).slice(1).map(Number);
  return [String((x1 + x2) >> 1), String((y1 + y2) >> 1)];
}

/** Nytt i 0.5: en voksen ber om at dagsplanen vises, og den kommer opp over det barnet holder på med. */
async function showOnTablet() {
  step("Vis på nettbrettet: nettbrettet logges inn og settes i barnevisning");
  let fields = [];
  await until("feltene for innlogging", () => {
    fields = [...screen().matchAll(/<node [^>]*>/g)].map((m) => m[0]).filter((n) => n.includes('class="android.widget.EditText"'));
    return fields.length >= 2;
  }, 60);
  adb("shell", "input", "tap", ...center(fields[0]));
  await sleep(1500);
  adb("shell", "input", "text", KONTO.epost);
  await sleep(800);
  // Tastaturet kan ha flyttet siden. Feltet for passord leses på nytt.
  fields = [...screen().matchAll(/<node [^>]*>/g)].map((m) => m[0]).filter((n) => n.includes('class="android.widget.EditText"'));
  adb("shell", "input", "tap", ...center(fields[1]));
  await sleep(1500);
  adb("shell", "input", "text", KONTO.passord);
  await sleep(800);
  adb("shell", "input", "keyevent", "66");
  await until("valg av rolle", () => /Forelder/.test(screen()) && /Lærer/.test(screen()), 60);
  shot("velg-rolle");
  tapMatch(/^\W*Barn\s*$/);
  // Barnesiden henter oppsettet, og appen får nøkkelen sin.
  await until("at appen har fått nøkkelen", () => notes().includes("nøkkel lagret"), 90);
  shot("barnevisning");
  // Skjermlesingen over slo av tjenesten et øyeblikk. Den må være på før den voksne trykker.
  await until("at tjenesten er på igjen", () => lastNote("tjeneste") === "på");

  step("Vis på nettbrettet: barnet gjør noe annet, den voksne trykker, og dagsplanen kommer opp");
  adb("shell", "input", "keyevent", "3");
  await sleep(2000);
  const call = async (path, body, token) => {
    const answer = await fetch(DATA + path, {
      method: "POST",
      headers: { apikey: DATA_KEY, "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify(body),
    });
    if (!answer.ok) throw new Error(path + " svarte " + answer.status + ": " + (await answer.text()).slice(0, 200));
    return answer.json();
  };
  const { access_token: token } = await call("/auth/v1/token?grant_type=password", { email: KONTO.epost, password: KONTO.passord });
  if ((await call("/rest/v1/rpc/unlock_adult", { pin: "1234", adult_role: "parent" }, token)) !== "ok") throw new Error("Den voksne ble ikke låst opp");
  const mark = notes().length;
  const id = await call("/rest/v1/rpc/send_nudge", { p_child: KONTO.barn, p_kind: "plan" }, token);
  await until("dagsplanen over startskjermen", () => overlay("Samtalebroa dagsplan"), 60);
  if (!notes().slice(mark).includes("dagsplan vises")) throw new Error("Appen sa ikke at dagsplanen vises");
  await sleep(6000);
  shot("dagsplan-over-andre-apper");
  if (!(await call("/rest/v1/rpc/nudge_shown", { p_id: id }, token))) throw new Error("Den voksne fikk ikke vite at dagsplanen ble vist");
  // Barnet lukker den selv.
  tapMark("dagsplan-sett");
  await until("at dagsplanen lukkes", () => !overlay("Samtalebroa dagsplan"));
  if (!notes().slice(mark).includes("dagsplan lukket")) throw new Error("Appen sa ikke at dagsplanen ble lukket");
  await sleep(1500);
  // Uten ny forespørsel kommer den ikke igjen.
  await sleep(25000);
  if (overlay("Samtalebroa dagsplan")) throw new Error("Dagsplanen kom opp igjen uten at noen ba om det");
  console.log("Vis på nettbrettet: bestått.");
}

/** Kaller databasen som den voksne i prøvekontoen. */
async function asAdult() {
  const call = async (path, body, token, method = "POST", extra = {}) => {
    const answer = await fetch(DATA + path, {
      method,
      headers: { apikey: DATA_KEY, "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!answer.ok) throw new Error(path + " svarte " + answer.status + ": " + (await answer.text()).slice(0, 200));
    const text = await answer.text();
    return text ? JSON.parse(text) : null;
  };
  const { access_token: token } = await call("/auth/v1/token?grant_type=password", { email: KONTO.epost, password: KONTO.passord });
  if ((await call("/rest/v1/rpc/unlock_adult", { pin: "1234", adult_role: "parent" }, token)) !== "ok") throw new Error("Den voksne ble ikke låst opp");
  return { call, token };
}

/** Nytt i 0.9: vekkeklokka. Nettbrettet sover, ringer til tiden, og barnet drar knappen og gjør morgenrutinen. */
async function wakeUp() {
  step("Vekkeklokke: en voksen stiller den tre minutter fram, og appen stiller den hos Android");
  // Klokka på nettbrettet avgjør, ikke klokka her.
  const [hour, minute] = adb("shell", "date", "+%H:%M").split(":").map(Number);
  const total = (hour * 60 + minute + 3) % (24 * 60);
  const time = String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
  const { call, token } = await asAdult();
  const made = await call("/rest/v1/alarms", {
    child_id: KONTO.barn, at_time: time, weekdays: [1, 2, 3, 4, 5, 6, 7],
    steps: [{ label: "Stå opp", symbol: "🛏️", image_path: null }],
  }, token, "POST", { Prefer: "return=representation" });
  const alarmId = made[0].id;
  console.log("Vekkeklokka er stilt på " + time + " (nettbrettets klokke var " + hour + ":" + String(minute).padStart(2, "0") + ").");
  // Barnesiden henter vekkeklokkene når den åpnes. Dagsplanen åpnes og lukkes, så forsiden lastes på nytt.
  adb("logcat", "-c");
  adb("shell", "am", "start", "-W", "-n", PKG + "/.Main");
  await until("barnets forside", () => /Dagen min/.test(screen()), 60);
  tapMatch(/Dagen min/);
  await sleep(4000);
  adb("shell", "input", "keyevent", "4");
  await until("at appen har stilt vekkeklokka", () => notes().includes("vekking stilt " + time), 60);
  await until("at tjenesten er på igjen", () => lastNote("tjeneste") === "på");

  step("Vekkeklokke: nettbrettet sover med skjermen av, og våkner selv når det er tid");
  adb("shell", "input", "keyevent", "3");
  await sleep(1500);
  adb("shell", "input", "keyevent", "223");
  await sleep(3000);
  if (!/mWakefulness=(Asleep|Dozing)/.test(adb("shell", "dumpsys", "power"))) console.log("NB: skjermen lot seg ikke slå av i emulatoren.");
  await until("at vekkeklokka ringer", () => notes().includes("vekking ringer"), 240);
  await until("at vekkingen vises", () => notes().includes("vekking vises"), 20);
  await until("at lyden er på", () => notes().includes("vekking lyd på"), 20);
  await until("at skjermen er slått på", () => /mWakefulness=Awake/.test(adb("shell", "dumpsys", "power")), 30);
  let wake = "";
  await until("bildet og knappen fra nettappen", () => {
    wake = screen();
    return /God morgen/.test(wake) && /Slå av vekkeklokka/.test(wake);
  }, 60);
  if (notes().includes("vekking uten nettapp")) throw new Error("Appen viste sin egen vekking, selv om nettappen kom fram");
  shot("vekking-ringer");
  // Tilbakeknappen slår ikke av vekkeklokka.
  adb("shell", "input", "keyevent", "4");
  await sleep(1500);
  if (notes().includes("vekking lukket") || notes().includes("vekking lyd av")) throw new Error("Tilbakeknappen slo av vekkeklokka");

  step("Vekkeklokke: barnet drar knappen, lyden stopper, og morgenrutinen kommer");
  const handle = [...wake.matchAll(/<node [^>]*>/g)].map((m) => m[0]).find((n) => /Slå av vekkeklokka/.test(n));
  const [x, y] = center(handle).map(Number);
  adb("shell", "input", "swipe", String(x), String(y), String(x + 1400), String(y), "900");
  await until("at vekkeklokka er slått av", () => notes().includes("vekking slått av"), 20);
  await until("at lyden er av", () => notes().includes("vekking lyd av"), 20);
  await until("første steg", () => /Stå opp/.test(screen()), 30);
  shot("vekking-steg");
  tapMatch(/Ferdig/);
  await until("at rutinen er ferdig", () => /Du er klar/.test(screen()), 30);
  shot("vekking-ferdig");
  tapMatch(/^Ferdig$/);
  await until("at vekkingen lukkes", () => notes().includes("vekking lukket"), 30);
  // De voksne ser hvordan det gikk.
  const runs = await call("/rest/v1/alarm_runs?alarm_id=eq." + alarmId + "&select=dismissed_at,steps_done,finished_at", undefined, token, "GET");
  if (!runs[0]?.dismissed_at || !runs[0]?.finished_at || runs[0].steps_done !== 1) throw new Error("Forløpet ble ikke lagret riktig: " + JSON.stringify(runs));
  // Neste vekking er stilt til samme tid i morgen, og vekkeklokka slås av før resten av prøven.
  if (!notes().filter((line) => line === "vekking stilt " + time).length) throw new Error("Neste vekking ble ikke stilt");
  await call("/rest/v1/alarms?id=eq." + alarmId, undefined, token, "DELETE");
  console.log("Vekkeklokke: bestått.");
}

/** Det som er nytt i 0.4: knappen til appens side i Android, og administratorbeskyttelse mot sletting. */
async function releaseExtras() {
  const openAdult = async () => {
    // Loggen tømmes først: i en lang test kan systemloggen ha rullet rundt, og da stemmer ikke lenger posisjonene i den.
    adb("logcat", "-c");
    adb("shell", "am", "start", "-W", "-a", "no.samtalebroa.app.VOKSEN", "-n", `${PKG}/.Main`);
    await until("PIN-skjermen", () => notes().includes("pin-tittel PIN-kode for voksne") && Boolean(lastNote("tast-1")), 40);
    await typePin("1234");
    await sleep(2000);
  };

  step("Tilgangen er slått av: den voksne får en knapp til appens side i Android");
  adb("shell", "settings", "delete", "secure", "enabled_accessibility_services");
  await sleep(3000);
  await openAdult();
  // Veiviseren (0.6): én ting mangler, og steget står med nummerert veiledning. Hjelpen for «Begrenset innstilling» er lukket.
  let guide = screen();
  if (!/\d ting mangler/.test(guide)) throw new Error("Veiviseren sa ikke at noe mangler");
  if (!guide.includes("Steg 1: La appen vises over andre apper")) throw new Error("Veiviseren viste ikke steget for tilgang");
  if (guide.includes("Åpne siden for Samtalebroa i Android")) throw new Error("Hjelpen skulle være lukket til den trengs");
  shot("veiviser-steg-1");
  // Den voksne prøver, men kommer tilbake uten at tilgangen er slått på: da åpnes hjelpen av seg selv.
  await until("knappen for tilgang", () => Boolean(lastNote("tilgang-knapp")));
  // Nytt i 0.10: før Android-innstillingene åpnes første gang, forklarer appen hva tilgangen brukes til og ber om samtykke.
  const [accessX, accessY] = lastNote("tilgang-knapp").split(" ");
  adb("logcat", "-c");
  adb("shell", "input", "tap", accessX, accessY);
  await until("samtykkeskjermen", () => notes().includes("samtykke vises"), 20);
  await sleep(1000);
  const consent = screen();
  for (const text of ["Samtalebroa ber om tilgjengelighetstilgang", "Dette bruker appen tilgangen til", "Dette ser appen", "Dette gjør appen ikke"]) {
    if (!consent.includes(text)) throw new Error("Samtykkeskjermen mangler: " + text);
  }
  if (focus().includes("settings") && !focus().includes(PKG)) throw new Error("Android-innstillingene ble åpnet før samtykket");
  shot("samtykke");
  // Knappene står nederst. Siden rulles, og appen skriver da hvor de står.
  adb("shell", "input", "swipe", "1280", "1300", "1280", "300", "400");
  await sleep(2000);
  // «Nei takk» fører tilbake til veiviseren, uten at innstillingene åpnes.
  tapMark("samtykke-nei");
  await until("at den voksne sa nei", () => notes().includes("samtykke nei"), 20);
  await sleep(1500);
  if (focus().includes("com.android.settings")) throw new Error("Innstillingene ble åpnet selv om den voksne sa nei");
  if (screen().includes("Det ble ikke slått på")) throw new Error("Et nei ble regnet som et forsøk");
  await until("knappen for tilgang igjen", () => Boolean(lastNote("tilgang-knapp")));
  tapMark("tilgang-knapp");
  await until("samtykkeskjermen igjen", () => notes().filter((line) => line === "samtykke vises").length >= 2, 20);
  await sleep(1000);
  adb("shell", "input", "swipe", "1280", "1300", "1280", "300", "400");
  await sleep(2000);
  tapMark("samtykke-ja");
  await until("at den voksne sa ja", () => notes().includes("samtykke ja"), 20);
  await until("Androids side for tilgjengelighet", () => focus().includes("settings") || focus().includes("Settings"), 30);
  adb("logcat", "-c");
  adb("shell", "input", "keyevent", "4");
  await until("knappen til appens side", () => Boolean(lastNote("appside-knapp")), 40);
  guide = screen();
  if (!guide.includes("Det ble ikke slått på")) throw new Error("Veiviseren sa ikke at forsøket ikke virket");
  if (!guide.includes("Tillat begrensede innstillinger")) throw new Error("Hjelpen for begrenset innstilling ble ikke vist");
  shot("veiviser-hjelp");
  tapMark("appside-knapp");
  await until("Androids side for appen", () => focus().includes("settings") || focus().includes("permissioncontroller"), 30);
  shot("appens-side-i-android");
  adb("shell", "input", "keyevent", "4");
  adb("shell", "settings", "put", "secure", "enabled_accessibility_services", `${PKG}/${PKG}.Guard`);
  await sleep(3000);

  step("Administratorbeskyttelse: Android nekter å slette appen til en voksen slår den av");
  await openAdult();
  // Tilgangen er på, så veiviseren viser neste steg: beskyttelsen mot sletting.
  await until("knappen for beskyttelse", () => Boolean(lastNote("beskytt-knapp")));
  const second = screen();
  if (!second.includes("Tilgangen er slått på")) throw new Error("Veiviseren sa ikke at tilgangen er på");
  if (!second.includes("Steg 2: Beskytt appen mot sletting")) throw new Error("Veiviseren viste ikke steget for beskyttelse");
  if (!second.includes("Appen kan slettes uten PIN-kode")) throw new Error("Veiviseren sa ikke at appen kan slettes");
  shot("for-beskyttelse");
  tapMark("beskytt-knapp");
  await until("Androids side for administratorer", () => /activate/i.test(screen()), 30);
  shot("admin-dialog");
  tapMatch(/^activate/i);
  await sleep(2500);
  await until("at appen er administrator", adminShown, 30);
  let refused = "";
  try {
    refused = adb("shell", "pm", "uninstall", PKG);
  } catch (failed) {
    refused = String(failed.stdout ?? failed.message);
  }
  console.log(`Forsøk på å slette: ${refused.trim()}`);
  if (!/DELETE_FAILED_DEVICE_POLICY_MANAGER/.test(refused) || !adb("shell", "pm", "list", "packages", PKG).includes(PKG)) {
    throw new Error("Android skulle ha nektet å slette appen mens beskyttelsen var på");
  }
  // Tilbake på appens side kan den voksne slå beskyttelsen av igjen.
  await sleep(2500);
  shot("beskyttelse-pa");
  // Beskyttelsen slås av igjen under «Mer».
  await until("knappen Mer", () => Boolean(lastNote("mer-knapp")));
  const [moreX, moreY] = lastNote("mer-knapp").split(" ");
  adb("logcat", "-c");
  adb("shell", "input", "tap", moreX, moreY);
  await until("knappen for å slette", () => Boolean(lastNote("slett-knapp")));
  // Knappen ligger nederst under «Mer». Siden rulles, og appen skriver da hvor knappen står.
  adb("shell", "input", "swipe", "1280", "1300", "1280", "300", "400");
  await sleep(2500);
  shot("mer-slett");
  // Nytt i 0.8: en voksen sletter appen herfra i ett grep. Beskyttelsen slås av, og Android spør en gang til.
  tapMark("slett-knapp");
  await until("spørsmålet om å slette", () => Boolean(lastNote("slett-bekreft")));
  await sleep(800);
  shot("slett-sporsmal");
  tapMark("slett-bekreft");
  await until("Androids side for sletting", () => /uninstall/i.test(screen()), 40);
  if (overlay("Samtalebroa lås")) throw new Error("PIN-låsen la seg over slettingen den voksne selv ba om");
  shot("android-slett");
  tapMatch(/^ok$/i);
  await until("at appen er slettet", () => !adb("shell", "pm", "list", "packages", PKG).includes(PKG), 60);
  console.log("Slettet av en voksen fra appens egen side.");
}

async function main() {
  step("Installerer appen og slår på tilgangen");
  try {
    adb("uninstall", PKG);
  } catch {
    // Appen var ikke installert.
  }
  console.log(adb("install", apk));
  if (!release) {
    adb("reverse", "tcp:3000", "tcp:3000");
    adb("reverse", "tcp:54321", "tcp:54321");
  }
  // En nystartet emulator kan henge seg et øyeblikk og legge en systemdialog («… isn't responding») over appen.
  // Slike dialoger skjules, og testen venter til startskjermen svarer.
  adb("shell", "settings", "put", "global", "hide_error_dialogs", "1");
  adb("shell", "am", "broadcast", "-a", "android.intent.action.CLOSE_SYSTEM_DIALOGS");
  await until("at emulatoren er rolig", () => !focus().includes("Not Responding"), 120);
  adb("logcat", "-b", "all", "-c");
  // Appen får lov til å installere sin egen oppdatering, slik en voksen ellers tillater første gang.
  if (!release) adb("shell", "appops", "set", PKG, "REQUEST_INSTALL_PACKAGES", "allow");
  adb("shell", "settings", "put", "secure", "enabled_accessibility_services", `${PKG}/${PKG}.Guard`);
  adb("shell", "settings", "put", "secure", "accessibility_enabled", "1");

  step("Første start: den voksne velger PIN-kode");
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
  await until("PIN-skjermen", () => lastNote("pin-tittel") === "Velg en PIN-kode for voksne" && Boolean(lastNote("tast-1")));
  shot("velg-pin");
  await typePin("1234");
  await until("gjenta koden", () => lastNote("pin-tittel") === "Tast koden en gang til");
  await typePin("1234");
  await until("de voksnes side", () => screen().includes("Samtalebroa på dette nettbrettet"));
  const adult = screen();
  if (!adult.includes("Tilgangen er slått på")) throw new Error("De voksnes side sier ikke at tilgangen er på");
  if (!adult.includes("Ingen innstillinger er hentet ennå")) throw new Error("De voksnes side skulle si at ingen innstillinger er hentet");
  shot("voksen");
  // «Ferdig» kan ligge under skjermkanten. Tilbakeknappen lukker siden på samme måte.
  adb("shell", "input", "keyevent", "4");
  if (release && !OFFLINE) {
    step("Appen viser samtalebroa.no");
    await until("innloggingssiden på samtalebroa.no", () => screen().includes("Logg inn"), 60);
    shot("nettappen");
    if (KONTO) {
      await showOnTablet();
      await wakeUp();
    }
  }

  // Skjermlesingen over slo av tjenesten et øyeblikk. Den skal komme tilbake av seg selv.
  await until("at tjenesten er på igjen", () => lastNote("tjeneste") === "på");

  step("PIN-sperren: appens side i Android-innstillingene krever kode når fristen er ute");
  // Koden ble nettopp tastet, så innstillingene er åpne en stund: 5 minutter, eller 15 sekunder i testbygget.
  await sleep(release ? 305000 : 300000 / SPEED + 2000);
  adb("shell", "am", "start", "-a", "android.settings.APPLICATION_DETAILS_SETTINGS", "-d", `package:${PKG}`);
  await until("låsen over appens side", () => overlay("Samtalebroa lås"));
  shot("las");
  await sleep(600);
  tapMark("pin-avbryt");
  await until("at låsen forsvinner", () => !overlay("Samtalebroa lås"));
  await sleep(2500);
  if (overlay("Samtalebroa lås")) throw new Error("Låsen kom tilbake over startskjermen");
  if (focus().includes("com.android.settings")) throw new Error(`«Tilbake» skulle føre til startskjermen, ikke bli i innstillingene: ${focus()}`);
  // Avinstallering er også sperret.
  adb("shell", "am", "start", "-a", "android.intent.action.DELETE", "-d", `package:${PKG}`);
  await until("låsen over avinstalleringen", () => overlay("Samtalebroa lås"));
  shot("las-avinstaller");
  // Feil kode slipper ikke gjennom. Riktig kode gjør det.
  await typePin("9999");
  await until("beskjed om feil kode", () => lastNote("pin-melding") === "Feil kode.");
  if (!overlay("Samtalebroa lås")) throw new Error("Feil kode åpnet låsen");
  await typePin("1234");
  await until("at riktig kode åpner", () => !overlay("Samtalebroa lås"));
  adb("shell", "input", "keyevent", "4");
  adb("shell", "input", "keyevent", "3");
  if (!adb("shell", "pm", "list", "packages", PKG).includes(PKG)) throw new Error("Appen ble borte");
  if (release) {
    const crashed = adb("logcat", "-d", "-b", "crash");
    if (crashed.includes(PKG)) throw new Error(`Appen krasjet:\n${crashed}`);
    await releaseExtras();
    console.log("\nBESTÅTT: installasjon, PIN-kode, samtalebroa.no i appen, sperre mot sletting, veiviseren med samtykke og hjelp, knapp til appens side, administratorbeskyttelse mot sletting og sletting av en voksen fra appen." + (KONTO ? " Med prøvekonto: Vis på nettbrettet og vekkeklokke." : ""));
    return;
  }

  step("Den voksne logger inn i appen");
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
  // Playwright trengs bare når nettappen inni appen skal styres, ikke når den ferdige appen prøves alene.
  const { _android: android } = await import("playwright");
  const [device] = await android.devices();
  const view = await device.webView({ pkg: PKG });
  const page = await view.page();
  const pages = () => page.context().pages();
  page.setDefaultTimeout(20000);
  const email = `skall-${Date.now()}@example.com`;
  const password = "riktig-hest-batteri";
  await page.goto(`${BASE}/opprett-profil/`);
  await page.getByLabel("Navnet ditt").fill("Kari Forelder");
  await page.getByLabel("E-post").fill(email);
  await page.getByLabel("Passord").fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Opprett profil" }).click();
  await page.waitForURL(/sjekk-e-post/);
  // Lenken i e-posten åpnes utenfor appen, slik den gjør på et ekte nettbrett.
  let link = "";
  await until("e-posten", async () => {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json();
    if (!list.messages?.length) return false;
    const full = await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0].ID}`)).json();
    link = (/https?:\/\/[^\s"'<>)\]]+\/auth\/v1\/verify[^\s"'<>)\]]+/.exec(full.Text ?? full.HTML) ?? [""])[0].replace(/&amp;/g, "&");
    return Boolean(link);
  });
  await fetch(link, { redirect: "manual" });
  await page.goto(`${BASE}/logg-inn/`);
  await page.getByLabel("E-post").fill(email);
  await page.getByLabel("Passord").fill(password);
  await page.getByRole("button", { name: "Logg inn" }).click();
  await page.waitForURL(/velg-rolle/);
  shot("innlogget");

  step("Øvepausen stilles inn: hvert 5. minutt, 2 oppgaver, varsel 2 minutter før (tiden går 20 ganger fortere i testbygget)");
  await page.evaluate(() => {
    localStorage.setItem("samtalebroa-jubel", JSON.stringify({ confetti: false, sound: false }));
    localStorage.setItem("samtalebroa-oppsett", JSON.stringify({ tablet: { on: true, minutes: 5, tasks: 2, warn: 2, snooze: true, quietFrom: "", quietTo: "" } }));
  });
  await page.goto(`${BASE}/barn/`);
  await page.getByRole("heading", { name: /^Hei/ }).waitFor();
  if ((await page.evaluate(() => window.SamtalebroaSkall.versjon())) === "") throw new Error("Appen oppga ingen versjon");
  // Barnet gjør noe annet på nettbrettet.
  adb("shell", "input", "keyevent", "3");

  step("Forvarselet kommer, og så øvepausen");
  await until("forvarselet", () => overlay("Samtalebroa varsel"), 25);
  shot("varsel");
  await until("øvepausen", () => overlay("Samtalebroa øvepause"), 15);
  // Android bruker et øyeblikk på å ta bort vinduet etter at appen har bedt om det.
  await until("at forvarselet forsvinner når øvepausen kommer", () => !overlay("Samtalebroa varsel"), 5);
  const pausePage = async () => {
    let found;
    await until("øvepausens side", () => (found = pages().find((p) => p.url().includes("ovepause=1"))) !== undefined);
    found.setDefaultTimeout(20000);
    return found;
  };
  let pause = await pausePage();
  await pause.getByRole("heading", { name: "Først øving. Så er du ferdig." }).waitFor();
  await pause.getByText("2 oppgaver. Velg en øvelse.").waitFor();
  shot("ovepause");

  step("Barnet ber om fem minutter til: øvepausen går bort og kommer tilbake, uten nytt tilbud");
  await pause.getByRole("button", { name: "Vent 5 minutter" }).click();
  await until("at øvepausen går bort", () => !overlay("Samtalebroa øvepause"));
  await until("at øvepausen kommer tilbake", () => overlay("Samtalebroa øvepause"), 30);
  pause = await pausePage();
  await pause.getByRole("heading", { name: "Først øving. Så er du ferdig." }).waitFor();
  if (await pause.getByRole("button", { name: "Vent 5 minutter" }).count()) throw new Error("Barnet fikk utsette to ganger");

  step("Tilbakeknappen og hjemknappen fører ikke ut av øvepausen");
  adb("shell", "input", "keyevent", "4");
  adb("shell", "input", "keyevent", "3");
  await sleep(1500);
  if (!overlay("Samtalebroa øvepause")) throw new Error("Øvepausen forsvant av tilbake- eller hjemknappen");

  step("Barnet gjør oppgavene, og øvepausen slipper av seg selv");
  await pause.getByRole("link", { name: "Sorter" }).click();
  await pause.getByRole("heading", { name: "Hvor hører den hjemme?" }).waitFor();
  for (let i = 0; i < 2; i++) {
    await until(`oppgave ${i + 1}`, async () => (await pause.locator(".dot.done").count()) === i);
    const right = await pause.locator(".sort-word").getAttribute("data-right");
    await pause.locator(`.basket[data-basket="${right}"]`).click();
    if (i === 0) shot("oppgave");
    await until(`at oppgave ${i + 1} er klart`, async () => (await pause.locator(".dot.done").count()) === i + 1 || (await pause.getByText("Nå er øvingen ferdig.").count()) > 0);
  }
  await pause.getByText("Nå er øvingen ferdig.").waitFor();
  shot("ferdig");
  await until("at øvepausen slipper", () => !overlay("Samtalebroa øvepause"), 15);

  step("Neste øvepause: en voksen hopper over den med PIN-koden");
  await until("neste øvepause", () => overlay("Samtalebroa øvepause"), 40);
  await sleep(2500);
  const before = notes().length;
  tapMark("voksen-knapp");
  await until("PIN-skjermen i øvepausen", () => notes().slice(before).includes("pin-tittel PIN-kode for voksne"));
  shot("voksen-hopper-over");
  await typePin("1234");
  await until("at øvepausen går bort", () => !overlay("Samtalebroa øvepause"));

  step("Appen melder fra om hvordan den har det");
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
  const state = await page.evaluate(() => JSON.parse(window.SamtalebroaSkall.tilstand()));
  if (state.tilgang !== true || state.kode !== 1 || !(state.sistePause > 0)) throw new Error(`Uventet tilstand: ${JSON.stringify(state)}`);

  step("Appen henter innstillingene selv, uten at noen åpner den");
  // Først lang tid til neste øvepause, slik at den ikke kommer i veien.
  const tablet = { on: true, minutes: 60, tasks: 2, warn: 2, snooze: true, quietFrom: "", quietTo: "" };
  await page.evaluate((value) => localStorage.setItem("samtalebroa-oppsett", JSON.stringify({ tablet: value })), tablet);
  await page.goto(`${BASE}/barn/`);
  await page.getByRole("heading", { name: /^Hei/ }).waitFor();
  // Så endres innstillingene uten at siden lastes på nytt, slik det er når en voksen endrer dem fra mobilen.
  await page.evaluate((value) => localStorage.setItem("samtalebroa-oppsett", JSON.stringify({ tablet: { ...value, on: false, tasks: 3 } })), tablet);
  await until("at appen henter innstillingene selv", () => notes().includes("innstillinger av oppgaver 3"), 90);

  step("Ny versjon: appen sier fra og oppdaterer seg selv. Går ikke det uten en voksen, oppdaterer den voksne");
  // Først nå finnes det en ny versjon. Tidligere i testen ville en oppdatering ha avbrutt de andre prøvene.
  const next = readFileSync("../web/install/Samtalebroa-0.0-ny.apk");
  writeFileSync("../web/install/versjon.json", JSON.stringify({ kode: 2, navn: "0.0-ny", fil: "Samtalebroa-0.0-ny.apk", sha256: createHash("sha256").update(next).digest("hex") }));
  adb("shell", "input", "keyevent", "3");
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
  await until("at appen finner den nye versjonen", () => notes().includes("nyeste versjon 2"), 30);
  await until("meldingen om ny versjon", () => (lastNote("melding:") ?? "").includes("Versjon 0.0-ny"), 30);
  shot("ny-versjon");
  // Barnet bruker noe annet. Da prøver appen å oppdatere seg selv, uten at noen trykker.
  adb("shell", "input", "keyevent", "3");
  const installed = () => adb("shell", "dumpsys", "package", PKG).includes("versionCode=2");
  let alone = false;
  await until("at appen prøver å oppdatere seg selv", () => (alone = installed()) || notes().some((line) => line.startsWith("oppdaterte selv, svar ") && !line.endsWith(" 0")), 150).catch(() => {});
  console.log(alone ? "Appen oppdaterte seg selv uten at noen trykket." : `Appen kunne ikke oppdatere seg selv uten en voksen: ${notes().filter((line) => line.startsWith("oppdater")).slice(-3).join(" | ")}`);
  let mark = notes().length;
  if (!alone) {
  adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
  await sleep(1500);
  mark = notes().length;
  tapMark("melding");
  await until("PIN-skjermen", () => notes().slice(mark).includes("pin-tittel PIN-kode for voksne"));
  await typePin("1234");
  await until("oppdateringsknappen", () => notes().slice(mark).some((line) => line.startsWith("oppdater-knapp ")));
  await sleep(800);
  shot("oppdater");
  tapMark("oppdater-knapp");
  await until("Androids spørsmål om oppdatering", () => notes().includes("oppdatering svar -1"), 60);
  await sleep(1500);
  shot("android-spor");
  // Androids egen dialog: «Do you want to update this app?» med knappen UPDATE.
  let pressed = false;
  for (let i = 0; i < 6 && !pressed; i++) {
    const node = [...screen().matchAll(/<node [^>]*>/g)].map((m) => m[0]).find((n) => /text="update"/i.test(n));
    if (node) {
      const [x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node).slice(1).map(Number);
      adb("shell", "input", "tap", String((x1 + x2) >> 1), String((y1 + y2) >> 1));
      pressed = true;
    } else await sleep(1000);
  }
  // Lar dialogen seg ikke lese, trykkes det der knappen ligger på denne skjermen.
  if (!pressed) adb("shell", "input", "tap", "1851", "876");
  }
  await until("at den nye versjonen er installert", installed, 90);
  if (!adb("shell", "dumpsys", "package", PKG).includes("versionName=0.0-ny")) throw new Error("Feil versjon etter oppdateringen");
  // Tjenesten kommer i gang igjen av seg selv, og PIN-koden er der fortsatt.
  mark = notes().length;
  await until("at tjenesten er på etter oppdateringen", () => notes().slice(mark).includes("tjeneste på") || lastNote("tjeneste") === "på", 60);
  if (!adb("shell", "settings", "get", "secure", "enabled_accessibility_services").includes(PKG)) throw new Error("Tilgangen ble slått av ved oppdateringen");
  // Rett etter installasjonen kan Android trenge et øyeblikk før appen lar seg åpne.
  mark = notes().length;
  await until("at appen er oppdatert og uten melding", () => {
    try {
      adb("shell", "am", "start", "-W", "-n", `${PKG}/.Main`);
    } catch {
      return false;
    }
    return notes().slice(mark).includes("melding: ingen");
  }, 60);
  shot("oppdatert");

  step("Ingen krasj");
  const crashes = adb("logcat", "-d", "-b", "crash");
  if (crashes.includes(PKG)) throw new Error(`Appen krasjet:\n${crashes}`);
  await device.close().catch(() => {});
  console.log("\nBESTÅTT: PIN-kode, sperre mot sletting, innlogging, forvarsel, øvepause, utsettelse, fullført runde, voksen-hopp, status, henting av innstillinger og oppdatering.");
}

main().then(
  () => process.exit(0),
  (failed) => {
    console.error("\nFEILET:", failed);
    shot("feil");
    try {
      const xml = screen();
      console.log("Skjermen ved feilen:");
      for (const node of xml.matchAll(/<node [^>]*>/g)) {
        const text = /text="([^"]*)"/.exec(node[0])?.[1];
        if (text) console.log(`  «${text}» ${/package="([^"]*)"/.exec(node[0])?.[1]} ${/bounds="([^"]*)"/.exec(node[0])?.[1]}`);
      }
      writeFileSync(`${OUT}/skjerm.xml`, xml);
      writeFileSync(`${OUT}/vinduer.txt`, adb("shell", "dumpsys", "window", "windows"));
    } catch {
      // Uten skjerminnhold holder loggen.
    }
    try {
      console.log("Appens egne notater:\n  " + notes().slice(-40).join("\n  "));
      console.log(focus());
      console.log(adb("shell", "dumpsys", "accessibility").split("\n").filter((line) => /Bound services|Enabled services|Binding services|Crashed services/i.test(line)).join("\n").slice(0, 1500));
    } catch {
      // Uten notater holder resten.
    }
    try {
      writeFileSync(`${OUT}/logcat.txt`, adb("logcat", "-d", "-b", "all"));
      console.log(adb("logcat", "-d", "-b", "crash"));
    } catch {
      // Loggen kunne ikke hentes.
    }
    process.exit(1);
  },
);
