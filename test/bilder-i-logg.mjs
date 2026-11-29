// Skriver skjermbildene fra emulatortesten til loggen som forminsket tekst, for den som bare kan lese loggen.
import { readdirSync } from "node:fs";
import sharp from "sharp";

const dir = "../diagnostic";
for (const file of readdirSync(dir).filter((name) => name.endsWith(".png")).sort()) {
  const small = await sharp(`${dir}/${file}`).resize({ width: 1000 }).jpeg({ quality: 60 }).toBuffer();
  console.log(`BILDE-START ${file.replace(".png", ".jpg")}`);
  for (const line of small.toString("base64").match(/.{1,2000}/g) ?? []) console.log(line);
  console.log("BILDE-SLUTT");
}
