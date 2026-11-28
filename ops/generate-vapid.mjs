import { createECDH } from 'node:crypto';

const keys = createECDH('prime256v1');
keys.generateKeys();

// The browser needs the uncompressed 65-byte public key. py-vapid expects
// the private scalar as exactly 32 bytes, including any leading zero.
const scalar = keys.getPrivateKey();
const privateKey = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
console.log(`VAPID_PUBLIC_KEY=${keys.getPublicKey().toString('base64url')}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey.toString('base64url')}`);
