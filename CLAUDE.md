# Darbo atmintinė

Vartotojas rašo lietuviškai: atsakymai, programėlių tekstai, README ir commit žinutės – lietuvių kalba.

## Kas čia yra
- **Šaknis:** „Pokalbių asistentas“ (interneto programėlė, žr. README.md).
- **`nusiskundimai/`:** klientų nusiskundimų programėlė. Paruošia laišką ks@getz.lt. iPhone naudoja ją per Safari.
- **`android/`:** ta pati programėlė kaip APK. `build.sh` įdeda `nusiskundimai/` failus į vidų, atskiro formos kodo nėra.
- **`tests/run.sh`:** nusiskundimų programėlės testai (16 patikrinimų).

GitHub Pages publikuoja `main`: https://shlajus1.github.io/pokalbiai/ (`/nusiskundimai/`, `/nusiskundimai/android.html`).
Repozitorija **vieša**: jokių raktų, slaptažodžių ar tikrų klientų duomenų.

## Laiško formatas (sandėlio reikalavimas, nekeisti be vartotojo prašymo)
Tema: `Klientas | Užsakymo arba sąskaitos nr. | Problema`. Pagal ją laiškai registruojami automatiškai, todėl „|“ laukuose pašalinamas.
Laiške būtina: parduotuvė / adresas, prekės ar brūkšninis kodas, aprašymas su kiekiais, pageidaujamas sprendimas, nuotraukos.
Atsakant ks@getz.lt lieka kopijoje, ta pati gija.

## Kaip keisti
1. Keiskite `nusiskundimai/`, paleiskite `tests/run.sh`.
2. Android: padidinkite `VERSION` faile `android/build.sh`, sukompiliuokite į `nusiskundimai/nusiskundimai.apk`.
   Reikia Android SDK (dl.google.com) ir **to paties** pasirašymo rakto. Jį turi vartotojas (`pasirasymo-raktas.zip`: `nusiskundimai.jks` ir `slaptazodis.txt`), paprašykite įkelti.
   Naujo rakto nekurkite: įdiegtos programėlės neatsinaujintų, o ją pašalinus dingtų telefone saugomas registras.
   Raktą laikykite už repozitorijos ribų.
3. iPhone versija atsinaujina pati, Android naudotojai naują APK diegia ranka.

## Išmoktos pamokos
- `mailto:` negali prisegti failų. Naršyklėje nuotraukos kopijuojamos kaip vienas PNG, Android jas prisega per `window.Native` tiltą.
- ZXing `decodeFromConstraints` kodo neatpažindavo, todėl kadrus imame patys (`readCode`).
- `build-tools;34.0.0` d8 lūžta su naujesne Java, naudojama 36.0.0.
- Debesies aplinkoje nėra KVM: emuliatorius labai lėtas, o WebView jame nulūžta net su tuščiu puslapiu. Formą Android sistemoje tikrinkite tikrame telefone.
