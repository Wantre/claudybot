// Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID) with Node's built-in crypto only. No npm dependency.
// node webpush.mjs gen            -> {"publicKey": b64url(65 bytes), "privateKey": b64url(32 bytes)} on stdout
// node webpush.mjs send < job.json -> job = {subscription:{endpoint,keys:{p256dh,auth}}, payload:"...", vapid:{publicKey,privateKey,subject}}
// node webpush.mjs selftest       -> encrypts then decrypts locally
import crypto from "node:crypto";

const b64u = (b) => Buffer.from(b).toString("base64url");
const unb64u = (s) => Buffer.from(s, "base64url");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();

function gen() {
  const ecdh = crypto.createECDH("prime256v1"); ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

function privKeyObject(pubRaw, privRaw) {
  return crypto.createPrivateKey({ key: { kty: "EC", crv: "P-256", d: b64u(privRaw), x: b64u(pubRaw.subarray(1, 33)), y: b64u(pubRaw.subarray(33, 65)) }, format: "jwk" });
}

export function encrypt(payload, p256dh, authSecret, asKeys) {
  const uaPublic = unb64u(p256dh), auth = unb64u(authSecret);
  const ecdh = crypto.createECDH("prime256v1");
  if (asKeys) ecdh.setPrivateKey(asKeys.priv); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = asKeys?.salt ?? crypto.randomBytes(16);
  const prkKey = hmac(auth, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const c = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ct]);
}

function decrypt(body, uaEcdh, authSecret) {  // test helper (user-agent side)
  const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  const shared = uaEcdh.computeSecret(asPublic);
  const prkKey = hmac(unb64u(authSecret), shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from("WebPush: info\0"), uaEcdh.getPublicKey(), asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
  const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return pt.subarray(0, pt.lastIndexOf(2)).toString();
}

export function vapidHeader(endpoint, vapid) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: vapid.subject || "https://claudybot.invalid" }));
  const key = privKeyObject(unb64u(vapid.publicKey), unb64u(vapid.privateKey));
  const sig = crypto.sign("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${vapid.publicKey}`;
}

async function send(job) {
  const { subscription: s, payload, vapid } = job;
  const body = encrypt(payload, s.keys.p256dh, s.keys.auth);
  const r = await fetch(s.endpoint, { method: "POST", body, headers: {
    Authorization: vapidHeader(s.endpoint, vapid), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "normal" } });
  return { status: r.status, gone: r.status === 404 || r.status === 410 };
}

const readStdin = async () => { let d = ""; for await (const c of process.stdin) d += c; return d; };
const cmd = process.argv[2];
if (cmd === "gen") console.log(JSON.stringify(gen()));
else if (cmd === "send") send(JSON.parse(await readStdin())).then((r) => console.log(JSON.stringify(r))).catch((e) => { console.log(JSON.stringify({ status: 0, error: String(e) })); });
else if (cmd === "selftest") {
  const ua = crypto.createECDH("prime256v1"); ua.generateKeys();
  const auth = b64u(crypto.randomBytes(16));
  const body = encrypt("bonjour Monsieur", b64u(ua.getPublicKey()), auth);
  const ok1 = decrypt(body, ua, auth) === "bonjour Monsieur";
  const v = gen();
  const h = vapidHeader("https://fcm.googleapis.com/fcm/send/x", v);
  const [hd, cl, sg] = h.split(" ")[1].slice(2, -1).split(".");
  const pub = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(unb64u(v.publicKey).subarray(1, 33)), y: b64u(unb64u(v.publicKey).subarray(33)) }, format: "jwk" });
  const ok2 = crypto.verify("sha256", Buffer.from(`${hd}.${cl}`), { key: pub, dsaEncoding: "ieee-p1363" }, unb64u(sg));
  console.log(JSON.stringify({ encrypt_decrypt: ok1, vapid_signature: ok2 }));
  process.exit(ok1 && ok2 ? 0 : 1);
}
