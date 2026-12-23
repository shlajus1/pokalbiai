# Pokalbių asistentas (interneto programėlė)

Įrašo pokalbį iPhone telefonu, paverčia jį tekstu ir paruošia santrauką, temas bei susitarimus.
Veikia Safari naršyklėje, Mac ir App Store nereikia.

## Kaip veikia
1. **Įrašymas** telefone. Kas 5 min. įrašas išsaugomas atskira dalimi, kad nedingtų, jei programėlė užsidarytų.
2. **Tekstas** paruošiamas per **Groq** (nemokamas Whisper modelis, lietuvių kalba) jau įrašymo metu.
3. **Analizė**, du būdai:
   - **Nemokamai:** mygtukas nukopijuoja tekstą su nurodymais, jį įklijuojate į Claude programėlę. Atsakymą galima įklijuoti atgal ir išsaugoti prie įrašo.
   - **Automatiškai:** su Anthropic API raktu (~0,08–0,15 $ už valandos pokalbį).

Įrašai ir raktai saugomi tik telefone (naršyklės atmintyje).

## Funkcijos
- **Įrašymas** telefone arba **esamo įrašo įkėlimas** (pvz., iš Diktofono: „Bendrinti“ → „Įrašyti į Failus“, tada programėlėje „Įkelti“). Dideli failai automatiškai dalijami į 10 min. dalis.
- **Kas ką pasakė:** Claude pagal turinį nustato kalbėtojus (vardus, jei jie minimi). Tai daroma ne pagal balsą, todėl galimi netikslumai.
- **Paieška** tarp visų pokalbių ir **Susitarimų sąrašas** iš visų pokalbių, su žymėjimu „atlikta“.
- **Braukimas į kairę** sąraše: „Persiųsti“ arba „Ištrinti“ (dar kartą paspaudus „Tikrai?“).
- **Raktų perkėlimas QR kodu:** kompiuteryje ⚙︎ → įveskite raktą → „QR kodas“ → nuskenuokite iPhone kamera.

## Paruošimas (vieną kartą)
1. **Groq raktas:** užsiregistruokite console.groq.com → *API Keys* → *Create API Key*. Nukopijuokite raktą (`gsk_...`).
2. **Programėlė internete:** failus reikia patalpinti nemokamame svetainių talpinime (pvz., GitHub Pages).
3. **iPhone:** atidarykite programėlės adresą **Safari** → „Bendrinti“ → **„Pridėti prie pradžios ekrano“**.
4. Nukopijuokite Groq raktą ir programėlėje paspauskite **„Įklijuoti raktą“** (arba naudokite QR kodą iš kompiuterio).
5. Pirmą kartą įrašant leiskite naudoti mikrofoną.

## Svarbu žinoti
- Įrašant **laikykite programėlę atidarytą** ir neužrakinkite ekrano. iPhone neleidžia interneto programėlėms įrašinėti fone. Ekranas pats neužges.
- Jei programėlė vis dėlto užsidarytų, išsaugotos dalys neprarandamos. Gali dingti tik paskutinės ~5 min.
- Groq nemokamas planas turi valandinius ir dienos limitus. Juos viršijus, programėlė palauks ir bandys dar kartą.
- Svarbius pokalbius eksportuokite mygtuku **„Dalintis“** (pvz., į Užrašus ar el. paštą).
- Prieš įrašydami gaukite pašnekovų sutikimą.

## Failai
`index.html`, `app.js`, `style.css`, `manifest.webmanifest`, `icon-*.png`. Jokių priklausomybių ar kompiliavimo nereikia.

# Klientų nusiskundimai (`nusiskundimai/`)

Atskira programėlė tame pačiame talpinime: `<svetainės adresas>/nusiskundimai/`. Paruošia nusiskundimo laišką
Kauno sandėliui (ks@getz.lt) su tema `Klientas | Užsakymo arba sąskaitos nr. | Problema` ir visais prašomais duomenimis.

- Formoje negalima praleisti privalomų laukų. Prekės kodą galima **nuskenuoti kamera**.
- **„Atidaryti laišką“** atidaro telefono pašto programėlę su užpildytu adresu, tema ir tekstu. Išsiunčiate jūs, iš savo pašto.
- **Nuotraukos:** interneto programėlė negali pati jų prisegti prie laiško. „Kopijuoti nuotraukas“ sudeda jas į vieną paveikslą, kurį įklijuojate į laišką.
- **Registras** rodo iš šio telefono išsiųstus nusiskundimus, jų būseną ir dažniausias problemas. Įspėja, jei tas pats numeris jau registruotas.
- Duomenys saugomi tik telefone. Programėlė veikia ir be ryšio.

Problemų ir sprendimų sąrašai bei gavėjo adresas yra `nusiskundimai/app.js` pradžioje. Brūkšninius kodus skaito [ZXing](https://github.com/zxing-js/library) (MIT).

## Android programėlė (`android/`)

Ta pati programėlė kaip APK: puslapio failai iš `nusiskundimai/` įdedami į vidų, o nuotraukos **prisegamos prie laiško automatiškai**.
Interneto leidimo ji neturi. Diegimo puslapis: `<svetainės adresas>/nusiskundimai/android.html`.

Pakeitus `nusiskundimai/` failus, APK reikia sukompiliuoti iš naujo: `android/build.sh nusiskundimai/nusiskundimai.apk`
(reikalavimai ir kintamieji aprašyti faile). Pasirašymo raktas repozitorijoje **nelaikomas**. Be jo įdiegtos programėlės atnaujinti nepavyks.
