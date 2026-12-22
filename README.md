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

## Install (Windows, 64-bit)

1. Download `Goldfish-Setup-<version>.exe` from this repository's Releases page
   and run it. It isn't code-signed, so Windows SmartScreen may warn about an
   unknown publisher; choose **More info → Run anyway**.
2. Goldfish opens on **Setup**. Click **Install Java and Forge**. This downloads
   about 350 MB from the two projects' own GitHub releases, checks it, and
   unpacks it into `%APPDATA%\Goldfish\engine`. No admin rights needed.

If you already have Java 17+ and Forge 2.0.16, Setup finds them or lets you pick
the folder. Other Forge versions won't work, because the table talks to Forge's
internals.

## Goldfish a deck

1. **Decks → Import list**, paste the list, and import it. The list needs a
   `Commander` section, or you can crown a card afterwards.
2. **Play**, choose your deck, leave the opponent on **Goldfish (does nothing)**,
   and start. The first start takes 10–20 seconds.

## Your data

Everything is stored in `%APPDATA%\Goldfish`. There is no account and no
tracking. Card data, prices and decklists come from Scryfall, MTGJSON, EDHREC,
EDHTop16, TopDeck.gg and TCGplayer, so building decks needs a
connection. Decks you play are also written to Forge's own deck folder, named
`Goldfish - <deck>`.

## Development

Needs Node 22.18 or newer.

```
npm install
npm run dev
```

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
