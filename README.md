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

## Paruošimas (vieną kartą)
1. **Groq raktas:** užsiregistruokite console.groq.com → *API Keys* → *Create API Key*. Nukopijuokite raktą (`gsk_...`).
2. **Programėlė internete:** failus reikia patalpinti nemokamame svetainių talpinime (pvz., GitHub Pages).
3. **iPhone:** atidarykite programėlės adresą **Safari** → „Bendrinti“ → **„Pridėti prie pradžios ekrano“**.
4. Programėlėje ⚙︎ **Nustatymai** → įklijuokite Groq raktą → *Išsaugoti*.
5. Pirmą kartą įrašant leiskite naudoti mikrofoną.

## Svarbu žinoti
- Įrašant **laikykite programėlę atidarytą** ir neužrakinkite ekrano. iPhone neleidžia interneto programėlėms įrašinėti fone. Ekranas pats neužges.
- Jei programėlė vis dėlto užsidarytų, išsaugotos dalys neprarandamos. Gali dingti tik paskutinės ~5 min.
- Groq nemokamas planas turi valandinius ir dienos limitus. Juos viršijus, programėlė palauks ir bandys dar kartą.
- Svarbius pokalbius eksportuokite mygtuku **„Dalintis“** (pvz., į Užrašus ar el. paštą).
- Prieš įrašydami gaukite pašnekovų sutikimą.

## Failai
`index.html`, `app.js`, `style.css`, `manifest.webmanifest`, `icon-*.png`. Jokių priklausomybių ar kompiliavimo nereikia.
