# Goldfish

Play Magic: The Gathering Commander decks against AI opponents, or against an
opponent that does nothing, so you can see how a deck runs on its own.

- **Decks.** Paste a list from Moxfield or Archidekt, add a precon, build from a
  commander, or browse EDHREC and cEDH tournament lists.
- **Play.** A full Commander table with one to three opponents. The rules are
  enforced by [Forge](https://github.com/Card-Forge/forge). There is also an
  opening-hand trainer and a short rules guide.
- **Career.** Start with a small grant, buy boosters at market prices, build
  decks from what you open, and enter tournaments.
- **Library.** Optional. Add the cards you own to see what each deck is missing.

## Run it from source

Needs Node 22.18 or newer and Git.

```
git clone https://github.com/Jeeves87/goldfish
cd goldfish
npm ci
npm run dev
```

The first `npm run dev` also downloads Electron. Goldfish then needs Java 17+
and Forge 2.0.16 (other Forge versions won't work, because the table talks to
Forge's internals). Either install them yourself, and the **Setup** tab finds
them or lets you pick the folder, or click **Install Java and Forge** there.

To build your own installer, run `npm run dist`. It ends up in `release/`.

## What to check first

- **There is one prebuilt binary in the repo**: the Forge bridge jar in
  `forge-bridge/build/`. Its source is five Java files next to it. To use your
  own build, install Forge 2.0.16 and a Temurin JDK 17+, then run
  `powershell -ExecutionPolicy Bypass -File forge-bridge/build.ps1 -Forge C:\Forge`.
  That replaces the jar.
- **The Setup button downloads two files**, Forge from Card-Forge's GitHub
  releases and Java from Eclipse Adoptium's. The URLs and SHA-256 hashes are
  pinned in `src/main/engine.ts`, and a file that doesn't match is thrown away.
- **It writes to** `%APPDATA%\Goldfish`, and to Forge's own data folder
  (`%APPDATA%\Forge`), where the decks you play are saved as
  `Goldfish - <deck>`.
- **Network calls** are made in `src/main/`: Scryfall, MTGJSON, EDHREC,
  EDHTop16, TopDeck.gg (only with your own API key), TCGplayer and GitHub. The
  window itself only loads card images, and its content security policy in
  `src/renderer/index.html` blocks other requests. There is no account and no
  tracking.
- **`npm audit` reports known issues** in `electron-builder`'s dependencies.
  Only `npm run dist` uses those.

## Windows installer

If you'd rather not build it, the Releases page has `Goldfish-Setup-<version>.exe`.
It isn't code-signed, so SmartScreen may warn about an unknown publisher.

## Goldfish a deck

1. **Decks → Import list**, paste the list, and import it. The list needs a
   `Commander` section, or you can crown a card afterwards.
2. **Play**, choose your deck, leave the opponent on **Goldfish (does nothing)**,
   and start. The first start takes 10–20 seconds.

## Development

| Command | What it does |
|---|---|
| `npm run typecheck` | Type-checks the app |
| `npm test` | List parsing and engine install tests |
| `npm run bridge` | Checks the compiled Forge bridge matches its source and the pinned Forge |
| `npm run dist` | Builds the Windows installer into `release/` |

The compiled bridge is checked in, so a JDK is only needed to change it. See
[forge-bridge/README.md](forge-bridge/README.md), which also covers moving to a
new Forge release.

Set `GOLDFISH_USER_DATA` to a folder to run with a separate profile.

## License

The app is under the [PolyForm Noncommercial License 1.0.0](LICENSE). The bridge
in `forge-bridge/` is GPL-3.0-or-later, as Forge is, and runs as a separate
process.

Goldfish is unofficial fan content and is not affiliated with or endorsed by
Wizards of the Coast. Magic: The Gathering, card names, text and images belong
to Wizards of the Coast.
