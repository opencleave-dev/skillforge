import type { PackageSignature, SigningKeyPair } from "../types.js";

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function wrapPem(label: string, derBytes: Uint8Array): string {
  const b64 = uint8ToBase64(derBytes);
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

function unwrapPem(pem: string, expectedLabel: string): Uint8Array {
  const clean = pem
    .replace(new RegExp(`-----BEGIN ${expectedLabel}-----`, "g"), "")
    .replace(new RegExp(`-----END ${expectedLabel}-----`, "g"), "")
    .replace(/\s+/g, "");
  if (!clean) {
    throw new Error(`Invalid or empty ${expectedLabel} PEM payload.`);
  }
  return base64ToUint8(clean);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", toArrayBuffer(bytes));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256Text(text: string): Promise<string> {
  return sha256Bytes(new TextEncoder().encode(text));
}

export async function computePublicKeyFingerprint(publicKeyPem: string): Promise<string> {
  const spkiBytes = unwrapPem(publicKeyPem, "PUBLIC KEY");
  return sha256Bytes(spkiBytes);
}

/**
 * Generates an Ed25519 signing keypair encoded as PKCS8 / SPKI PEM strings.
 */
export async function generateSigningKeyPair(): Promise<SigningKeyPair> {
  const pair = (await globalThis.crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;

  const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey("spki", pair.publicKey));
  const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const publicKeyPem = wrapPem("PUBLIC KEY", spki);
  const privateKeyPem = wrapPem("PRIVATE KEY", pkcs8);
  const fingerprint = await computePublicKeyFingerprint(publicKeyPem);

  return {
    algorithm: "Ed25519",
    fingerprint,
    publicKeyPem,
    privateKeyPem,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Signs a canonical payload string using an Ed25519 PKCS8 private key PEM.
 */
export async function signPayloadWithKey(
  payloadText: string,
  privateKeyPem: string,
  options: {
    signedFile?: PackageSignature["signedFile"] | string;
    publicKeyPemOverride?: string;
  } = {},
): Promise<PackageSignature> {
  const pkcs8Bytes = unwrapPem(privateKeyPem, "PRIVATE KEY");
  const privKey = await globalThis.crypto.subtle.importKey(
    "pkcs8",
    toArrayBuffer(pkcs8Bytes),
    "Ed25519",
    true,
    ["sign"],
  );

  let publicKeyPem = options.publicKeyPemOverride;
  if (!publicKeyPem) {
    const jwk = await globalThis.crypto.subtle.exportKey("jwk", privKey);
    const derivedPub = await globalThis.crypto.subtle.importKey(
      "jwk",
      { kty: jwk.kty, crv: jwk.crv, x: jwk.x },
      "Ed25519",
      true,
      ["verify"],
    );
    const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey("spki", derivedPub));
    publicKeyPem = wrapPem("PUBLIC KEY", spki);
  }

  const data = new TextEncoder().encode(payloadText);
  const sigBuf = await globalThis.crypto.subtle.sign("Ed25519", privKey, toArrayBuffer(data));
  const fingerprint = await computePublicKeyFingerprint(publicKeyPem);

  return {
    algorithm: "Ed25519",
    signedFile: (options.signedFile ?? "CHECKSUMS.sha256") as PackageSignature["signedFile"],
    fingerprint,
    publicKeyPem,
    signatureBase64: uint8ToBase64(new Uint8Array(sigBuf)),
    signedAt: new Date().toISOString(),
  };
}

/**
 * Signs CHECKSUMS.sha256 using an Ed25519 PKCS8 private key PEM.
 */
export async function signChecksumsPayload(
  checksumsText: string,
  privateKeyPem: string,
  publicKeyPemOverride?: string,
): Promise<PackageSignature> {
  return signPayloadWithKey(checksumsText, privateKeyPem, {
    signedFile: "CHECKSUMS.sha256",
    publicKeyPemOverride,
  });
}

/**
 * Verifies a detached Ed25519 signature over an expected payload string.
 */
export async function verifyChecksumsSignature(
  checksumsText: string,
  signature: PackageSignature,
  expectedPublicKeyPem?: string,
  expectedSignedFile: string = "CHECKSUMS.sha256",
): Promise<{ valid: boolean; fingerprint: string; errors: string[] }> {
  const errors: string[] = [];

  if (signature.algorithm !== "Ed25519") {
    errors.push(`Unsupported signature algorithm '${String(signature.algorithm)}'.`);
    return { valid: false, fingerprint: "", errors };
  }

  if (signature.signedFile !== expectedSignedFile) {
    errors.push(
      `Signature must cover '${expectedSignedFile}', got '${String(signature.signedFile ?? "(missing)")}'.`,
    );
  }

  if (!signature.signatureBase64 || !signature.signatureBase64.trim()) {
    errors.push("Signature payload 'signatureBase64' is empty.");
    return { valid: false, fingerprint: "", errors };
  }

  const actualFingerprint = await computePublicKeyFingerprint(signature.publicKeyPem).catch(
    () => "",
  );
  if (!actualFingerprint) {
    errors.push("Invalid embedded public key PEM.");
    return { valid: false, fingerprint: "", errors };
  }

  if (actualFingerprint !== signature.fingerprint) {
    errors.push("Signer fingerprint mismatch against embedded SPKI public key.");
  }

  if (expectedPublicKeyPem) {
    const expectedFingerprint = await computePublicKeyFingerprint(expectedPublicKeyPem).catch(
      () => "",
    );
    if (!expectedFingerprint || expectedFingerprint !== actualFingerprint) {
      errors.push(
        `Package signed by key ${actualFingerprint.slice(0, 16)}…, expected trusted key ${expectedFingerprint ? expectedFingerprint.slice(0, 16) + "…" : "(invalid)"}.`,
      );
    }
  }

  try {
    const pubDer = unwrapPem(signature.publicKeyPem, "PUBLIC KEY");
    const pubKey = await globalThis.crypto.subtle.importKey(
      "spki",
      toArrayBuffer(pubDer),
      "Ed25519",
      false,
      ["verify"],
    );
    const sigBytes = base64ToUint8(signature.signatureBase64);
    const payloadBytes = new TextEncoder().encode(checksumsText);
    const verified = await globalThis.crypto.subtle.verify(
      "Ed25519",
      pubKey,
      toArrayBuffer(sigBytes),
      toArrayBuffer(payloadBytes),
    );
    if (!verified) {
      errors.push("Ed25519 cryptographic signature check failed over CHECKSUMS.sha256.");
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : "Failed to verify Ed25519 signature.");
  }

  return {
    valid: errors.length === 0,
    fingerprint: actualFingerprint,
    errors,
  };
}
