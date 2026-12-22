/**
 * Everything that differs between the Windows build and the Linux (Steam Deck)
 * build lives here, so the rest of the main process asks one question instead
 * of sprinkling `process.platform` checks around.
 *
 * Rule for this file: the Windows branch of every function returns exactly what
 * the code did before Linux support existed. The Linux branch is additive.
 *
 * Electron-free (paths, env and child processes only), like forge.ts, so it can
 * be exercised headless.
 */
import { existsSync,readdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export const isWindows = process.platform === 'win32'

// ---------------------------------------------------------------- Java / Forge

/** java executable file name. */
export const javaBin = isWindows ? 'java.exe' : 'java'

/** Folders whose children are JDK/JRE installs (each with bin/<javaBin>), newest picked by name. */
export function javaRoots(): string[] {
  if (isWindows) {
    return ['Eclipse Adoptium', 'Java', 'Microsoft', 'Zulu', 'BellSoft', 'Amazon Corretto']
      .flatMap((v) => [join('C:\\Program Files', v), join('C:\\Program Files (x86)', v)])
  }
  const home = homedir()
  // SteamOS has a read-only root, so a Deck's Java usually lives in $HOME.
  return ['/usr/lib/jvm', '/usr/java', '/opt', join(home, '.jdks'), join(home, '.sdkman', 'candidates', 'java'),
    join(home, '.local', 'share', 'java'), join(home, '.local', 'lib'), join(home, 'java'), home]
}

/** Forge's own launcher in its install folder. */
export const forgeLauncher = isWindows ? 'forge.exe' : 'forge.sh'

/**
 * Forge's default user folder when forge.profile.properties doesn't move it
 * (ForgeProfileProperties.getDefaultDirs: %APPDATA%\Forge on Windows,
 * ~/.forge on Linux).
 */
export function forgeUserDir(): string {
  if (isWindows) return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Forge')
  return join(homedir(), '.forge')
}

/** Folders that may be a Forge install, plus parents whose forge* children may be. */
export function forgeCandidates(): { roots: string[]; parents: string[] } {
  const home = homedir()
  if (isWindows) {
    const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    return {
      roots: ['C:\\Forge', 'C:\\Games\\Forge', join(home, 'Forge'), join(local, 'Programs', 'Forge'),
        'C:\\Program Files\\Forge', 'C:\\Program Files (x86)\\Forge', 'D:\\Forge'],
      parents: [home, join(home, 'Downloads'), join(home, 'Desktop'), 'C:\\']
    }
  }
  return {
    roots: [join(home, 'Forge'), join(home, 'Games', 'Forge'), join(home, 'Applications', 'Forge'), '/opt/forge', '/opt/Forge'],
    parents: [home, join(home, 'Downloads'), join(home, 'Desktop'), join(home, 'Games'), join(home, 'Applications'), '/opt']
  }
}

/** First existing `<root>/<child>/bin/<javaBin>` paths under the given roots. */
export function findJavaInstalls(): string[] {
  const found: string[] = []
  for (const root of javaRoots()) {
    try {
      for (const d of readdirSync(root)) {
        if (!isWindows && !/^(jdk|jre|java|temurin|openjdk|zulu|graalvm|corretto)/i.test(d) && root === homedir()) continue
        const exe = join(root, d, 'bin', javaBin)
        if (existsSync(exe)) found.push(exe)
      }
    } catch {
      // vendor / folder not present
    }
  }
  return found
}

