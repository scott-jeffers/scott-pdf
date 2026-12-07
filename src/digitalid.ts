// Digital IDs (certificates) for signing, and checking signatures in PDFs.
// Everything happens on this device: private keys are read from the file the
// person picks, used once, and never stored.

import forge from "node-forge";
import type { SignatureInfo } from "./engine/protocol";
import { SIG_CONTENTS_BYTES } from "./engine/signatures";

const { asn1, pki, pkcs12, pkcs7, util } = forge;

export interface DigitalId {
  key: forge.pki.rsa.PrivateKey;
  cert: forge.pki.Certificate;
  chain: forge.pki.Certificate[];
  name: string;
  email: string | null;
  issuer: string;
  selfSigned: boolean;
  notAfter: Date;
}

function toBinary(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
  return s;
}

function fromBinary(s: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function attr(name: forge.pki.Certificate["subject"], short: string): string | null {
  const a = name.getField(short);
  return a ? String(a.value) : null;
}

/** Read a .p12 / .pfx digital ID. Throws a friendly error for a wrong password. */
export function readDigitalId(data: ArrayBuffer, password: string): DigitalId {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    p12 = pkcs12.pkcs12FromAsn1(asn1.fromDer(toBinary(new Uint8Array(data))), false, password);
  } catch (err) {
    const msg = String((err as Error).message ?? err);
    if (/OID is not RSA/i.test(msg)) throw new Error("This digital ID uses an elliptic-curve key. ScottPDF can sign with RSA keys only so far.");
    if (/password|MAC/i.test(msg) || /Invalid/.test(msg)) throw new Error("That password didn't open the digital ID.");
    throw new Error("That file isn't a digital ID ScottPDF can read (.p12 or .pfx).");
  }
  const keyBags = [
    ...(p12.getBags({ bagType: pki.oids.pkcs8ShroudedKeyBag })[pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(p12.getBags({ bagType: pki.oids.keyBag })[pki.oids.keyBag] ?? []),
  ];
  const certs = (p12.getBags({ bagType: pki.oids.certBag })[pki.oids.certBag] ?? []).map((b) => b.cert).filter((c): c is forge.pki.Certificate => !!c);
  const key = keyBags.find((b) => b.key)?.key as forge.pki.rsa.PrivateKey | undefined;
  if (!key) throw new Error("This file has no private key, so it can't be used to sign.");
  // The signing certificate is the one whose public key matches the private key.
  const cert = certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n?.equals(key.n)) ?? certs[0];
  if (!cert) throw new Error("This file has no certificate to sign with.");
  const name = attr(cert.subject, "CN") ?? attr(cert.subject, "O") ?? "Unknown signer";
  return {
    key,
    cert,
    chain: certs.filter((c) => c !== cert),
    name,
    email: attr(cert.subject, "E") ?? attr(cert.subject, "emailAddress"),
    issuer: attr(cert.issuer, "CN") ?? attr(cert.issuer, "O") ?? "",
    selfSigned: cert.isIssuer(cert),
    notAfter: cert.validity.notAfter,
  };
}

/** Make a new self-signed digital ID. Returns the .p12 file and the ID. */
export async function createDigitalId(opts: { name: string; email: string; organization: string; password: string; years: number }): Promise<{ p12: Uint8Array<ArrayBuffer>; id: DigitalId }> {
  const keys = await new Promise<forge.pki.rsa.KeyPair>((resolve, reject) =>
    pki.rsa.generateKeyPair({ bits: 2048, workers: 0 }, (err, kp) => (err ? reject(err) : resolve(kp))),
  );
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01" + util.bytesToHex(forge.random.getBytesSync(15));
  const now = new Date();
  cert.validity.notBefore = new Date(now.getTime() - 60_000);
  cert.validity.notAfter = new Date(now);
  cert.validity.notAfter.setFullYear(now.getFullYear() + opts.years);
  const attrs: forge.pki.CertificateField[] = [{ name: "commonName", value: opts.name }];
  if (opts.organization) attrs.push({ name: "organizationName", value: opts.organization });
  if (opts.email) attrs.push({ name: "emailAddress", value: opts.email });
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: "basicConstraints", cA: false },
    { name: "keyUsage", digitalSignature: true, nonRepudiation: true },
    { name: "extKeyUsage", emailProtection: true },
    { name: "subjectKeyIdentifier" },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12Asn1 = pkcs12.toPkcs12Asn1(keys.privateKey, [cert], opts.password, { algorithm: "aes256", friendlyName: opts.name });
  const p12 = fromBinary(asn1.toDer(p12Asn1).getBytes());
  return { p12, id: readDigitalId(p12.slice().buffer, opts.password) };
}

const latin1 = new TextDecoder("latin1");

/**
 * Fill in a prepared PDF (from the engine's sign-prepare): write the byte
 * range, sign the covered bytes and put the signature into /Contents.
 */
export function signPrepared(pdf: Uint8Array, id: DigitalId, date: Date): Uint8Array {
  const text = latin1.decode(pdf);
  const range = /\[\s*0\s+999999999\s+999999999\s+999999999\s*\]/g;
  let m: RegExpExecArray | null;
  let last: RegExpExecArray | null = null;
  while ((m = range.exec(text))) last = m;
  if (!last) throw new Error("Couldn't find the signature placeholder.");
  // The reserved space is a hex string of zeros; earlier signatures start with real data.
  const start = text.lastIndexOf("<" + "0".repeat(SIG_CONTENTS_BYTES * 2) + ">");
  if (start < 0) throw new Error("Couldn't find the signature placeholder.");
  const end = text.indexOf(">", start) + 1;
  const holeLength = end - start - 2;

  const ranges = [0, start, end, pdf.length - end];
  const rangeText = `[${ranges.join(" ")}]`;
  if (rangeText.length > last[0].length) throw new Error("This file is too large to sign.");
  const out = pdf.slice();
  const padded = rangeText.padEnd(last[0].length, " ");
  for (let i = 0; i < padded.length; i++) out[last.index + i] = padded.charCodeAt(i);

  const signed = new Uint8Array(start + (pdf.length - end));
  signed.set(out.subarray(0, start), 0);
  signed.set(out.subarray(end), start);

  const p7 = pkcs7.createSignedData();
  p7.content = util.createBuffer(toBinary(signed));
  p7.addCertificate(id.cert);
  for (const c of id.chain) p7.addCertificate(c);
  p7.addSigner({
    key: id.key,
    certificate: id.cert,
    digestAlgorithm: pki.oids.sha256,
    authenticatedAttributes: [
      { type: pki.oids.contentType, value: pki.oids.data },
      { type: pki.oids.messageDigest },
      { type: pki.oids.signingTime, value: date as unknown as string },
    ],
  });
  p7.sign({ detached: true });
  const der = asn1.toDer(p7.toAsn1()).getBytes();
  const hex = util.bytesToHex(der);
  if (hex.length > holeLength) throw new Error("The signature is too large for the space reserved for it.");
  const filled = hex.padEnd(holeLength, "0");
  for (let i = 0; i < filled.length; i++) out[start + 1 + i] = filled.charCodeAt(i);
  return out;
}

// ---- Checking signatures ---------------------------------------------------------

export interface SignatureCheck {
  info: SignatureInfo;
  status: "valid" | "invalid" | "unknown";
  /** One-line summary. */
  summary: string;
  details: string[];
  signer: string;
  issuer: string;
  selfSigned: boolean;
  signedAt: Date | null;
}

const HASHES: Record<string, string> = {
  "1.3.14.3.2.26": "SHA-1",
  "2.16.840.1.101.3.4.2.1": "SHA-256",
  "2.16.840.1.101.3.4.2.2": "SHA-384",
  "2.16.840.1.101.3.4.2.3": "SHA-512",
};
const CURVES: Record<string, string> = { "1.2.840.10045.3.1.7": "P-256", "1.3.132.0.34": "P-384", "1.3.132.0.35": "P-521" };

type Asn1 = forge.asn1.Asn1;

function nameOf(seq: Asn1): Record<string, string> {
  const out: Record<string, string> = {};
  for (const set of seq.value as Asn1[]) {
    for (const atv of set.value as Asn1[]) {
      const [oid, val] = atv.value as Asn1[];
      out[asn1.derToOid(oid.value as string)] = util.decodeUtf8(val.value as string);
    }
  }
  return out;
}

function readTime(t: Asn1): Date {
  return t.type === asn1.Type.UTCTIME ? asn1.utcTimeToDate(t.value as string) : asn1.generalizedTimeToDate(t.value as string);
}

interface RawCert {
  serial: string;
  issuer: Record<string, string>;
  subject: Record<string, string>;
  notBefore: Date;
  notAfter: Date;
  spki: Uint8Array<ArrayBuffer>;
  keyAlg: string;
  curve: string | null;
}

function readCert(cert: Asn1): RawCert {
  const tbs = (cert.value as Asn1[])[0].value as Asn1[];
  const o = tbs[0].tagClass === asn1.Class.CONTEXT_SPECIFIC ? 1 : 0;
  const validity = tbs[o + 3].value as Asn1[];
  const spki = tbs[o + 5];
  const alg = ((spki.value as Asn1[])[0].value as Asn1[]);
  const keyAlg = asn1.derToOid(alg[0].value as string);
  const param = alg[1];
  return {
    serial: tbs[o].value as string,
    issuer: nameOf(tbs[o + 2]),
    subject: nameOf(tbs[o + 4]),
    notBefore: readTime(validity[0]),
    notAfter: readTime(validity[1]),
    spki: fromBinary(asn1.toDer(spki).getBytes()),
    keyAlg,
    curve: param && param.type === asn1.Type.OID ? CURVES[asn1.derToOid(param.value as string)] ?? null : null,
  };
}

const CN = "2.5.4.3";
const O = "2.5.4.10";

function display(n: Record<string, string>): string {
  return n[CN] ?? n[O] ?? "Unknown";
}

/** DER-encoded ECDSA signature → the raw r‖s form WebCrypto expects. */
function ecdsaRaw(der: string, size: number): Uint8Array<ArrayBuffer> {
  const seq = asn1.fromDer(der);
  const [r, s] = (seq.value as Asn1[]).map((x) => fromBinary(x.value as string));
  const fix = (b: Uint8Array) => {
    while (b.length > size && b[0] === 0) b = b.subarray(1);
    const out = new Uint8Array(size);
    out.set(b, size - b.length);
    return out;
  };
  const out = new Uint8Array(size * 2);
  out.set(fix(r), 0);
  out.set(fix(s), size);
  return out;
}

function pdfDate(s: string | null): Date | null {
  const m = s && /D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?([Z+-])?(\d\d)?'?(\d\d)?/.exec(s);
  if (!m) return null;
  const [, y, mo = "01", d = "01", h = "00", mi = "00", se = "00", z, oh = "00", om = "00"] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${se}${!z || z === "Z" ? "Z" : `${z}${oh}:${om}`}`;
  const date = new Date(iso);
  return isNaN(date.getTime()) ? null : date;
}

export async function checkSignature(info: SignatureInfo): Promise<SignatureCheck> {
  const base: SignatureCheck = {
    info,
    status: "unknown",
    summary: "",
    details: [],
    signer: info.name ?? "Unknown signer",
    issuer: "",
    selfSigned: false,
    signedAt: pdfDate(info.date),
  };
  if (!info.contents || !info.signedData) return { ...base, summary: "The signature data is missing or damaged." , status: "invalid" };
  if (!/adbe\.pkcs7\.detached|ETSI\.CAdES\.detached/i.test(info.subFilter))
    return { ...base, summary: `This signature type (${info.subFilter || "unknown"}) can't be checked by ScottPDF yet.` };
  try {
    const msg = pkcs7.messageFromAsn1(asn1.fromDer(toBinary(new Uint8Array(info.contents)), { parseAllBytes: false } as never)) as unknown as {
      rawCapture: Record<string, unknown>;
    };
    const raw = msg.rawCapture as {
      certificates?: Asn1;
      authenticatedAttributes?: Asn1[];
      signature: string;
      digestAlgorithm: string;
      serial: string;
    };
    const certs = ((raw.certificates?.value as Asn1[]) ?? []).map(readCert);
    const cert = certs.find((c) => c.serial === raw.serial) ?? certs[0];
    if (!cert) return { ...base, summary: "The signature doesn't include the signer's certificate, so it can't be checked." };
    base.signer = display(cert.subject);
    base.issuer = display(cert.issuer);
    base.selfSigned = JSON.stringify(cert.subject) === JSON.stringify(cert.issuer);
    const hash = HASHES[asn1.derToOid(raw.digestAlgorithm)];
    if (!hash) return { ...base, summary: "This signature uses a hash method ScottPDF can't check." };
    const attrs = raw.authenticatedAttributes;
    if (!attrs) return { ...base, summary: "This signature has no signed attributes, which ScottPDF can't check yet." };

    // 1. The document bytes must match the digest the signer signed.
    let digest: Uint8Array | null = null;
    for (const a of attrs) {
      const [oid, set] = a.value as Asn1[];
      const id = asn1.derToOid(oid.value as string);
      if (id === pki.oids.messageDigest) digest = fromBinary((set.value as Asn1[])[0].value as string);
      if (id === pki.oids.signingTime) base.signedAt = readTime((set.value as Asn1[])[0]);
    }
    const actual = new Uint8Array(await crypto.subtle.digest(hash, info.signedData));
    const intact = !!digest && digest.length === actual.length && digest.every((b, i) => b === actual[i]);

    // 2. The signed attributes must carry a valid signature from the certificate's key.
    const signedAttrs = fromBinary(asn1.toDer(asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SET, true, attrs)).getBytes());
    let sigOk: boolean | null = null;
    if (cert.keyAlg === "1.2.840.113549.1.1.1") {
      const key = await crypto.subtle.importKey("spki", cert.spki, { name: "RSASSA-PKCS1-v1_5", hash }, false, ["verify"]);
      sigOk = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromBinary(raw.signature), signedAttrs);
    } else if (cert.keyAlg === "1.2.840.10045.2.1" && cert.curve) {
      const size = { "P-256": 32, "P-384": 48, "P-521": 66 }[cert.curve]!;
      const key = await crypto.subtle.importKey("spki", cert.spki, { name: "ECDSA", namedCurve: cert.curve }, false, ["verify"]);
      sigOk = await crypto.subtle.verify({ name: "ECDSA", hash }, key, ecdsaRaw(raw.signature, size), signedAttrs);
    }

    const details: string[] = [];
    const when = base.signedAt;
    if (when && (when < cert.notBefore || when > cert.notAfter)) details.push("The certificate wasn't valid at the signing time.");
    else if (new Date() > cert.notAfter) details.push(`The certificate expired on ${cert.notAfter.toLocaleDateString()} (after signing, which is normal for older documents).`);
    if (!info.coversWholeFile) details.push("More was added to the file after this signature (for example, another signature or filled-in fields). The signed version itself is unchanged.");
    details.push(
      base.selfSigned
        ? "The signer made this certificate themselves (self-signed), so the name isn't confirmed by anyone else. Check it with the signer if it matters."
        : `Certificate issued by ${base.issuer}. ScottPDF doesn't check certificates against a list of trusted authorities yet, so confirm the signer's identity if it matters.`,
    );

    if (sigOk === null) return { ...base, details, summary: intact ? "The document is unchanged since signing, but this key type can't be checked yet." : "The document has changed since it was signed." , status: intact ? "unknown" : "invalid" };
    if (!intact) return { ...base, details, status: "invalid", summary: "The document has been changed since it was signed. This signature is no longer valid." };
    if (!sigOk) return { ...base, details, status: "invalid", summary: "The signature doesn't match the signer's certificate. It may have been tampered with." };
    return { ...base, details, status: "valid", summary: `Signed by ${base.signer}. The document hasn't changed since it was signed.` };
  } catch (err) {
    console.error(err);
    return { ...base, status: "unknown", summary: "ScottPDF couldn't read this signature." };
  }
}
