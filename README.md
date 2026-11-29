# Samtalebroa – apptest

Her prøves den ferdige Android-appen for [Samtalebroa](https://samtalebroa.no) i en emulator før den legges ut.

- `apk/` inneholder appfilen som skal prøves. Det er den samme filen som lastes ned fra samtalebroa.no/install.
- `test/prov-appen.mjs` installerer appen i en Android-emulator, velger PIN-kode, ser at appen viser samtalebroa.no,
  og kontrollerer at appen ikke kan slettes uten PIN-koden.

Prosjektet inneholder bare appfilen og testen. Kildekoden ligger et annet sted.
