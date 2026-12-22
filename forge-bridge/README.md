# Goldfish Forge bridge

A small Java program that runs [Forge](https://github.com/Card-Forge/forge)'s
Magic: The Gathering rules engine without a window, so Goldfish can host
Commander games against it.

## License

This directory is licensed under the **GNU General Public License, version 3 or
later** (see [LICENSE](LICENSE)), separately from the rest of Goldfish. The
bridge is compiled against Forge's classes and runs in the same JVM as Forge,
which is GPL-3.0, so the bridge is GPL too.

Goldfish never links against it. It starts the bridge as its own process, and
the two talk only in JSON lines over stdin/stdout (see
`src/atlis/bridge/Protocol.java`). Keep it that way: something both sides need
should become a new message, not shared code.

## Building

The compiled jar in `build/` is checked in, so nobody needs a JDK to run
Goldfish. After changing `src/`, or to move to a new Forge release, rebuild it
with a Temurin JDK 17+ and that Forge installed:

```
powershell -ExecutionPolicy Bypass -File build.ps1 -Forge C:\Forge
```

This also updates `build/bridge.json`, which records the Forge version and a
hash of the source. `npm run bridge` checks both. The Forge version has to match
`FORGE` in `src/main/engine.ts`, which is the release Goldfish installs.

The package is called `atlis.bridge` after ATLIS, the app the bridge was
written for.
