/**
 * `node sign.mjs <key file> <version> <installer>`: signs the Windows installer the way Tauri's updater wants it (a
 * minisign signature), and writes it beside the installer as `.sig`. The password of the key file is in
 * `ANDROID_KEY_PASSWORD`. `node sign.mjs --public <key file>` prints the public key for `apps/windows/tauri.conf.json`.
 *
 * There is one secret for both apps: the Windows key is derived from Android's, in one direction only. With another key
 * file it is another key, and Bard on Windows then takes no update before it was installed by hand once more.
 *
 * It uses nothing but Node, as nothing else may run beside the key.
 */
import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

const base64 = (bytes) => Buffer.from(bytes).toString('base64');

export function keyOf(file, password) {
  if (!password) throw new Error('there is no password');
  const secret = Buffer.concat([createHash('sha512').update(file).digest(), Buffer.from(password)]);
  const seed = Buffer.from(hkdfSync('sha256', secret, 'bard', 'windows updates 1', 32));
  // What Node takes for a private key of Ed25519 is this head and the seed.
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  const open = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);
  const id = createHash('sha256').update(open).digest().subarray(0, 8);
  return { key, open, id };
}

/** As it stands in `tauri.conf.json`. */
export const publicText = ({ open, id }) => base64(`untrusted comment: minisign public key of Bard\n${base64(Buffer.concat([Buffer.from('Ed'), id, open]))}\n`);

/** The version is signed too: an old installer can't be passed off as a new one. */
export function signatureOf({ key, id }, version, name, bytes, seconds = Math.floor(Date.now() / 1_000)) {
  const own = sign(null, createHash('blake2b512').update(bytes).digest(), key);
  const comment = `timestamp:${seconds}\tfile:${name}\tversion:${version}`;
  const all = sign(null, Buffer.concat([own, Buffer.from(comment)]), key);
  return base64(`untrusted comment: signature of Bard\n${base64(Buffer.concat([Buffer.from('ED'), id, own]))}\ntrusted comment: ${comment}\n${base64(all)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  if (args[0] === '--example') {
    // For the test in `apps/windows/src/update.rs`: a key of nobody's.
    const key = keyOf(Buffer.from('no key at all'), 'example');
    console.log(JSON.stringify({ pubkey: publicText(key), signature: signatureOf(key, '26.1231.525', 'setup.exe', Buffer.from('an installer'), 1_798_694_700) }, null, 2));
  } else if (args[0] === '--public') {
    console.log(publicText(keyOf(readFileSync(args[1]), process.env.ANDROID_KEY_PASSWORD)));
  } else {
    const [file, version, installer] = args;
    writeFileSync(`${installer}.sig`, signatureOf(keyOf(readFileSync(file), process.env.ANDROID_KEY_PASSWORD), version, basename(installer), readFileSync(installer)));
  }
}
