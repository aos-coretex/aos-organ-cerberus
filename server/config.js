/**
 * Cerberus configuration — environment-driven, AOS/SAAS aware.
 *
 * No `llm` section. Cerberus is deterministic — its absence is part of the contract.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const registryPath = join(__dirname, '..', 'config', 'credential-registry.json');
const { registered } = JSON.parse(readFileSync(registryPath, 'utf8'));

export default {
  name: 'Cerberus',
  port: parseInt(process.env.CERBERUS_PORT || '4023', 10),
  binding: process.env.CERBERUS_BINDING || '127.0.0.1',
  spineUrl: process.env.SPINE_URL || 'http://127.0.0.1:4000',
  graphUrl: process.env.GRAPH_URL || 'http://127.0.0.1:4020',
  // Keychain service name for credential store (relay c0m-2)
  keychainService: process.env.CERBERUS_KEYCHAIN_SERVICE || 'com.coretex.cerberus',
  // Registered credential account names (from config/credential-registry.json)
  registeredCredentials: registered,
  // source_organ precondition — always "Thalamus" (ATM routing invariant)
  requiredAtmSourceOrgan: 'Thalamus',
};
