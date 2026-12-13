#!/usr/bin/env node
/**
 * Makes a P-256 key pair for the server registry.
 *
 * It prints only, and writes no file: the private key belongs in a GitHub
 * secret named REGISTRY_SIGNING_KEY.
 */
import { generateKeyPairSync } from "node:crypto";

const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicDer = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const privateDer = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");

const keyId = "k1";

console.log("Key id suggestion: " + keyId);
console.log("");
console.log("Public key, for the keys array of registry/public-keys.json:");
console.log("");
console.log(
  JSON.stringify(
    {
      keyId,
      publicKey: publicDer,
    },
    null,
    2,
  ),
);
console.log("");
console.log("Private key, PKCS8 DER base64:");
console.log("");
console.log("  " + privateDer);
console.log("");
console.log("WARNING: store this only as a GitHub secret named REGISTRY_SIGNING_KEY;");
console.log("never commit or share it.");
